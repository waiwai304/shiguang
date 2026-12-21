<?php
declare(strict_types=1);
namespace License;

/* 拾光套餐与 AI 中转：后台填上游模型，客户端用卡密开通，请求经本站转发。
 *
 * 只新增文件和表，不改 check.php / core.php 的校验逻辑。入口都写成 .php 文件（nginx 会把不带斜杠的目录地址 301 走）：
 *   POST /api/plan/activate.php             卡密 + 设备号 + 设备公钥 → 一对凭证、到期时间、模型接口地址
 *   POST /api/plan/validate.php             换新的访问凭证（带刷新凭证）
 *   POST /api/llm/chat/completions.php      带访问凭证，转发到上游模型
 *   GET/POST /relay-api.php                 后台的 AI 中转页（复用现有的登录、CSRF、审计）；云端备份那一页也走它
 *
 * 上游的接口地址、Key、模型名都存在 settings 表里（Key 加密），卡密与套餐凭证单独几张表。
 *
 * ───────────── 只有“激活过的那台手机”能用 ─────────────
 *
 * 光有凭证是不够的，每一个带凭证的请求还要过三道：
 *   1. 设备：请求头 X-Plan-Device 必须和凭证上记的设备一致（服务器存的是设备号的哈希）；
 *   2. 签名：设备在系统密钥库里有一对密钥，私钥导不出来；激活时只把公钥交给服务器，
 *      之后每个请求都用私钥对「方法 + 路径 + 时间戳 + 随机数 + 请求体的哈希」签名（头 X-Plan-* ）；
 *   3. 防重放：时间戳和服务器相差不能超过 PLAN_SIGN_SKEW 秒，随机数在 PLAN_NONCE_WINDOW 秒内只能出现一次。
 * 所以把凭证拷到别处没有用：既要知道设备号，要有那台手机的私钥。
 *
 * 凭证分两种。访问凭证（Authorization: Bearer）只能调模型，PLAN_ACCESS_TTL 秒就过期；刷新凭证只能用来换新的访问凭证，
 * 每用一次就作废（挪进 plan_retired）。已经作废的刷新凭证又出现，说明同一份凭证有两处在用：
 * 把这一串凭证全部作废（plan_conflict），手机上要用卡密重新激活——正版手机上有卡密，偷凭证的人没有。
 *
 * ───────────── 重装与换机 ─────────────
 *
 * 设备的密钥对在系统密钥库里，应用卸载、重装（或清数据）会连密钥一起删掉，本机的套餐记录也没了。所以重装之后：
 *   同一台设备重新激活（设备编号来自系统，重装不变）：公钥变了说明密钥对是新生成的，直接换上、退掉旧公钥名下的凭证，不用找管理员；
 *   换到另一台设备：按后台设的间隔（plan_rebind_hours，默认 24 小时）自助换绑——退掉旧设备的全部凭证、绑到新设备，旧的手机马上不能用；
 *   间隔没到再换，拒绝并告知还要等多久（rebindAfter）；间隔设成 0 就维持旧行为，只能后台解绑。每一次自助换绑都记进日志。
 *
 * 每张卡每天最多调用 relay_daily_limit 次（后台可改，单张卡还能单独设），按北京时间的自然日算，用 plan_usage 记账。
 *
 * ───────────── 卡密怎么到期 ─────────────
 *
 * plan_cards.valid_days 记着两种记法：
 *   0        到期时间在生成时就定死。给熟人手工发卡用。
 *   大于 0   「激活后 N 天有效」：生成时填的到期时间是最晚激活时间，第一次激活（plan_cards.activated_at）时才把真正的
 *            到期时间定下来，之后解绑再激活也不顺延。放在发卡平台上慢慢卖的卡要用这一种，不然卖得越晚剩下的天数越少。 */

require_once __DIR__ . '/core.php';
guard_environment();

const PLAN_PRODUCT = 'shiguang-plan';
const PLAN_MAX_BODY = 8192;
const RELAY_MAX_BODY = 8 * 1024 * 1024;
const PLAN_ACTIVATE_FAILURES = 30;
const PLAN_ACTIVATE_WINDOW = 600;
const RELAY_LIMIT = 600;
const RELAY_WINDOW = 600;
/* 访问凭证能用多久 */
const PLAN_ACCESS_TTL = 3600;
/* 签名里的时间戳和服务器差多少秒以内算数 */
const PLAN_SIGN_SKEW = 300;
/* 随机数记多久（要比时间戳的容差长，过期的时间戳先被拒） */
const PLAN_NONCE_WINDOW = 900;
/* 后台没填“最大输出 Token”时的上限 */
const RELAY_MAX_TOKENS_DEFAULT = 6000;
/* 每张卡每天最多调用多少次（后台可改；0 是不限） */
const RELAY_DAILY_LIMIT_DEFAULT = 200;
/* 两次自助换机最少隔多少小时（后台可改；0 是不许自助换机，只能后台解绑） */
const PLAN_REBIND_HOURS_DEFAULT = 24;
/* 一次最多生成多少张卡 */
const PLAN_BATCH_MOST = 500;
/* 转发给上游的字段白名单：其余的一律不带 */
const RELAY_FIELDS = ['messages', 'temperature', 'top_p', 'max_tokens', 'response_format', 'tools', 'tool_choice'];
const PLAN_DEFAULT_PUBLIC_BASE = 'https://api.ianit.top/api/llm/chat/completions.php';
/* 第一版下发的是目录地址，服务器上会被跳转；存成这个值的自动换成 .php 入口 */
const PLAN_LEGACY_PUBLIC_BASE = 'https://api.ianit.top/api/llm';

/* ----------------------------------------------------------------------------------------------- */
/* 表和设置                                                                                          */

function relay_migrate(): void {
    static $done = false;
    if ($done) return;
    $db = db();
    $db->exec('CREATE TABLE IF NOT EXISTS plan_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        code_hash TEXT NOT NULL UNIQUE,
        code_hint TEXT NOT NULL,
        code_box TEXT NOT NULL,
        name TEXT NOT NULL,
        note TEXT NOT NULL DEFAULT \'\',
        expires_at INTEGER NOT NULL,
        enabled INTEGER NOT NULL DEFAULT 1,
        created_at INTEGER NOT NULL,
        updated_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL DEFAULT 0,
        revision TEXT NOT NULL,
        daily_limit INTEGER NOT NULL DEFAULT 0,
        conflicts INTEGER NOT NULL DEFAULT 0,
        valid_days INTEGER NOT NULL DEFAULT 0,
        activated_at INTEGER NOT NULL DEFAULT 0,
        rebound_at INTEGER NOT NULL DEFAULT 0)');
    $db->exec('CREATE TABLE IF NOT EXISTS plan_devices (
        card_id INTEGER NOT NULL REFERENCES plan_cards(id) ON DELETE CASCADE,
        device TEXT NOT NULL,
        first_seen INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        pubkey TEXT NOT NULL DEFAULT \'\',
        PRIMARY KEY (card_id, device))');
    $db->exec('CREATE TABLE IF NOT EXISTS plan_tokens (
        token_hash TEXT PRIMARY KEY,
        card_id INTEGER NOT NULL REFERENCES plan_cards(id) ON DELETE CASCADE,
        device TEXT NOT NULL,
        issued_at INTEGER NOT NULL,
        expires_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL DEFAULT 0,
        kind TEXT NOT NULL DEFAULT \'access\',
        family TEXT NOT NULL DEFAULT \'\')');
    $db->exec('CREATE INDEX IF NOT EXISTS plan_tokens_card ON plan_tokens(card_id)');
    /* 用过就作废的刷新凭证留个哈希：再出现就是“同一份凭证两处在用” */
    $db->exec('CREATE TABLE IF NOT EXISTS plan_retired (
        token_hash TEXT PRIMARY KEY,
        card_id INTEGER NOT NULL,
        family TEXT NOT NULL,
        retired_at INTEGER NOT NULL)');
    $db->exec('CREATE TABLE IF NOT EXISTS plan_usage (
        card_id INTEGER NOT NULL REFERENCES plan_cards(id) ON DELETE CASCADE,
        day TEXT NOT NULL,
        requests INTEGER NOT NULL DEFAULT 0,
        prompt_tokens INTEGER NOT NULL DEFAULT 0,
        completion_tokens INTEGER NOT NULL DEFAULT 0,
        PRIMARY KEY (card_id, day))');
    /* 第一版建的表没有下面这几列，补上 */
    plan_ensure_column('plan_cards', 'daily_limit', 'INTEGER NOT NULL DEFAULT 0');
    plan_ensure_column('plan_cards', 'conflicts', 'INTEGER NOT NULL DEFAULT 0');
    plan_ensure_column('plan_devices', 'pubkey', 'TEXT NOT NULL DEFAULT \'\'');
    plan_ensure_column('plan_tokens', 'kind', 'TEXT NOT NULL DEFAULT \'access\'');
    plan_ensure_column('plan_tokens', 'family', 'TEXT NOT NULL DEFAULT \'\'');
    plan_ensure_column('plan_cards', 'valid_days', 'INTEGER NOT NULL DEFAULT 0');
    plan_ensure_column('plan_cards', 'activated_at', 'INTEGER NOT NULL DEFAULT 0');
    plan_ensure_column('plan_cards', 'rebound_at', 'INTEGER NOT NULL DEFAULT 0');
    $done = true;
}

function plan_ensure_column(string $table, string $column, string $definition): void {
    foreach (db()->query('PRAGMA table_info(' . $table . ')')->fetchAll() as $row) {
        if ((string)$row['name'] === $column) return;
    }
    db()->exec('ALTER TABLE ' . $table . ' ADD COLUMN ' . $column . ' ' . $definition);
}

function relay_config(): array {
    $limit = setting_get('relay_daily_limit');
    $rebind = setting_get('plan_rebind_hours');
    return [
        'base' => (string)setting_get('relay_base'),
        'publicBase' => (string)setting_get('relay_public_base'),
        'keyHint' => (string)setting_get('relay_key_hint'),
        'hasKey' => setting_get('relay_key_box') !== null,
        'textModel' => (string)setting_get('relay_text_model'),
        'visionModel' => (string)setting_get('relay_vision_model'),
        'temperature' => (string)setting_get('relay_temperature'),
        'maxTokens' => (string)setting_get('relay_max_tokens'),
        'dailyLimit' => $limit === null ? RELAY_DAILY_LIMIT_DEFAULT : max(0, (int)$limit),
        /* 两次自助换机最少隔多少小时：0 是不许自助换机，只能后台解绑 */
        'rebindHours' => $rebind === null ? PLAN_REBIND_HOURS_DEFAULT : max(0, (int)$rebind),
        'enabled' => setting_get('relay_enabled') === '1',
        'updatedAt' => (int)(setting_get('relay_updated_at') ?? 0),
    ];
}

function relay_upstream_key(): string {
    $box = setting_get('relay_key_box');
    if ($box === null) return '';
    return unseal(base64_decode($box, true), derived('relay-upstream-key'));
}

/* 下发给客户端的模型接口地址：以 .php 结尾的地址客户端原样使用（见 core/ai/client.ts 的 chatCompletionsUrl）。
 * 后台填了别的地址时，客户端会在后面拼 /chat/completions。 */
function relay_public_base(): string {
    $base = rtrim(relay_config()['publicBase'], '/');
    if ($base === '' || $base === PLAN_LEGACY_PUBLIC_BASE) $base = PLAN_DEFAULT_PUBLIC_BASE;
    if (substr($base, -17) === '/chat/completions') $base .= '.php';
    return $base;
}

function plan_code_hash(string $code): string {
    return hash_hmac('sha256', $code, derived('plan-code-hash'));
}

function plan_code_hint(string $code): string {
    $cut = strlen($code) > 20 ? 6 : 2;
    return substr($code, 0, $cut) . '…' . substr($code, -3);
}

function plan_device_mark(string $device): string {
    return hash_hmac('sha256', $device, derived('plan-device-hash'));
}

function plan_token_hash(string $token): string {
    return hash_hmac('sha256', $token, derived('plan-token-hash'));
}

function plan_iso(int $at): string {
    return gmdate('Y-m-d\TH:i:s\Z', $at);
}

/* 北京时间的自然日（例如 2026-12-16）。每日额度按它算 */
function plan_day(int $now = 0): string {
    return gmdate('Y-m-d', ($now ?: time()) + 8 * 3600);
}

/* 离北京时间 0 点还有多少秒 */
function plan_seconds_to_midnight(int $now = 0): int {
    return 86400 - ((($now ?: time()) + 8 * 3600) % 86400);
}

/* 这张卡每天最多调用多少次：自己设了用自己的，没设（0）用全局的 */
function plan_daily_limit(array $card): int {
    $own = (int)($card['daily_limit'] ?? 0);
    return $own > 0 ? $own : (int)relay_config()['dailyLimit'];
}

function plan_used(int $cardId, string $day): int {
    return (int)run('SELECT requests FROM plan_usage WHERE card_id = ? AND day = ?', [$cardId, $day])->fetchColumn();
}

function plan_public(array $card): array {
    $config = relay_config();
    return [
        'ok' => true,
        'expiresAt' => plan_iso((int)$card['expires_at']),
        'baseUrl' => relay_public_base(),
        'textModel' => $config['textModel'],
        'visionModel' => $config['visionModel'] !== '' ? $config['visionModel'] : $config['textModel'],
        'planId' => 'monthly',
        'planName' => '按月套餐',
        'dailyLimit' => plan_daily_limit($card),
        'usedToday' => plan_used((int)$card['id'], plan_day()),
    ];
}

/* ----------------------------------------------------------------------------------------------- */
/* 公共入口的通用部分                                                                                */

function relay_cors(): void {
    /* 这几个入口只有安卓应用会调（走原生通道，不受跨域限制），所以不放 Access-Control-Allow-Origin：网页调不了。 */
    if ($_SERVER['REQUEST_METHOD'] === 'OPTIONS') {
        http_response_code(204);
        exit;
    }
}

function relay_raw(int $limit): string {
    $length = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
    if ($length > $limit) throw new \InvalidArgumentException('请求过大', 413);
    $raw = (string)file_get_contents('php://input', false, null, 0, $limit + 1);
    if (strlen($raw) > $limit) throw new \InvalidArgumentException('请求过大', 413);
    return $raw;
}

function relay_json(string $raw): array {
    $body = json_decode($raw, true);
    if (!is_array($body)) throw new \InvalidArgumentException('请求格式错误', 400);
    return $body;
}

function relay_body(int $limit): array {
    return relay_json(relay_raw($limit));
}

function relay_deny(string $message, int $status, string $detail = '', array $extra = [], array $headers = []): void {
    if ($detail !== '') audit('api', '', '拒绝', $detail);
    foreach ($headers as $name => $value) header($name . ': ' . $value);
    json_out(['ok' => false, 'message' => $message] + $extra, $status);
}

function relay_bearer(): string {
    $header = text($_SERVER['HTTP_AUTHORIZATION'] ?? ($_SERVER['REDIRECT_HTTP_AUTHORIZATION'] ?? null));
    if ($header === '' && function_exists('getallheaders')) {
        foreach (getallheaders() as $name => $value) {
            if (strtolower((string)$name) === 'authorization') $header = text($value);
        }
    }
    if (preg_match('/^Bearer\s+([A-Za-z0-9_-]{20,200})$/D', $header, $match)) return $match[1];
    return '';
}

function relay_valid_code(string $code): bool {
    return strlen($code) >= 8 && strlen($code) <= 128 && preg_match('/^[A-Za-z0-9_-]+$/D', $code);
}

function relay_valid_device(string $device): bool {
    return strlen($device) >= 8 && strlen($device) <= 128 && preg_match('/^[A-Za-z0-9_-]+$/D', $device);
}

/* ----------------------------------------------------------------------------------------------- */
/* 凭证、设备与签名                                                                                   */

function plan_pem(string $publicKey): string {
    return "-----BEGIN PUBLIC KEY-----\n" . chunk_split($publicKey, 64, "\n") . "-----END PUBLIC KEY-----\n";
}

/* 激活时带来的设备公钥：base64 的 DER，必须是 P-256 的椭圆曲线公钥。返回规范写法 */
function plan_check_pubkey(string $encoded): string {
    $der = base64_decode($encoded, true);
    if ($der === false || strlen($der) < 32 || strlen($der) > 300) throw new \InvalidArgumentException('设备公钥不可用', 400);
    $key = openssl_pkey_get_public(plan_pem(base64_encode($der)));
    $details = $key ? openssl_pkey_get_details($key) : false;
    $curve = is_array($details) ? (string)($details['ec']['curve_name'] ?? '') : '';
    if (!is_array($details) || (int)$details['type'] !== OPENSSL_KEYTYPE_EC
        || !in_array($curve, ['prime256v1', 'P-256', 'secp256r1'], true)) {
        throw new \InvalidArgumentException('设备公钥不可用（需要 P-256）', 400);
    }
    return base64_encode($der);
}

/* 发一对凭证：一个新的刷新凭证（记进 plan_tokens，kind = refresh）和一个访问凭证（kind = access，PLAN_ACCESS_TTL 秒后过期）。
 * $retireOld：这张卡原来的刷新凭证挪进 plan_retired——之后它再出现就按“同一份凭证两处在用”处理。 */
function plan_issue(int $cardId, string $mark, string $family, int $cardExpires, bool $retireOld): array {
    $now = time();
    $access = base64url(random_bytes(32));
    $refresh = base64url(random_bytes(32));
    $until = min($now + PLAN_ACCESS_TTL, $cardExpires);
    immediate(db(), function () use ($cardId, $mark, $family, $cardExpires, $retireOld, $now, $until, $access, $refresh) {
        if ($retireOld) {
            run('INSERT OR IGNORE INTO plan_retired (token_hash, card_id, family, retired_at)
                SELECT token_hash, card_id, family, ? FROM plan_tokens WHERE card_id = ? AND kind = \'refresh\'', [$now, $cardId]);
            run('DELETE FROM plan_tokens WHERE card_id = ? AND kind = \'refresh\'', [$cardId]);
        }
        run('DELETE FROM plan_tokens WHERE card_id = ? AND expires_at <= ?', [$cardId, $now]);
        run('INSERT INTO plan_tokens (token_hash, card_id, device, issued_at, expires_at, last_seen, kind, family)
            VALUES (?, ?, ?, ?, ?, ?, \'refresh\', ?)', [plan_token_hash($refresh), $cardId, $mark, $now, $cardExpires, $now, $family]);
        run('INSERT INTO plan_tokens (token_hash, card_id, device, issued_at, expires_at, last_seen, kind, family)
            VALUES (?, ?, ?, ?, ?, ?, \'access\', ?)', [plan_token_hash($access), $cardId, $mark, $now, $until, $now, $family]);
    });
    return ['token' => $access, 'refresh' => $refresh, 'tokenExpiresAt' => plan_iso($until)];
}

/* 已经作废的刷新凭证又被拿来用：这一串凭证全部作废，这张卡记一笔冲突 */
function plan_conflict(int $cardId, string $family, string $detail): void {
    immediate(db(), function () use ($cardId, $family) {
        run('DELETE FROM plan_tokens WHERE card_id = ? AND family = ?', [$cardId, $family]);
        run('UPDATE plan_cards SET conflicts = conflicts + 1 WHERE id = ?', [$cardId]);
    });
    audit('api', '', '拒绝', '套餐凭证冲突，这一串凭证已全部作废：' . $detail);
}

function plan_header(string $name): string {
    return text($_SERVER['HTTP_' . strtoupper(str_replace('-', '_', $name))] ?? '');
}

/* 签名：对「方法 + 路径 + 时间戳 + 随机数 + 请求体的哈希」用设备的私钥签。时间戳不能离服务器太远，随机数不能重复 */
function plan_verify_signature(string $publicKey, string $raw, string $name): void {
    $timestamp = plan_header('X-Plan-Timestamp');
    $nonce = plan_header('X-Plan-Nonce');
    $signature = plan_header('X-Plan-Signature');
    $now = time();
    if (!ctype_digit($timestamp) || abs($now - (int)$timestamp) > PLAN_SIGN_SKEW) {
        relay_deny('手机上的时间和服务器差得太多，请把时间设成自动获取', 401, '', ['code' => 'clock', 'serverTime' => $now]);
    }
    if (!preg_match('/^[0-9a-f]{16,64}$/D', $nonce)) relay_deny('请求格式错误', 401, '', ['code' => 'format']);
    $seen = 'plan-nonce:' . hash('sha256', $publicKey . '|' . $nonce);
    if (bucket_count($seen) > 0) relay_deny('这个请求已经用过了', 401, '套餐签名重放：' . $name, ['code' => 'replay']);
    bucket_hit($seen, PLAN_NONCE_WINDOW);
    $path = (string)parse_url($_SERVER['REQUEST_URI'] ?? '', PHP_URL_PATH);
    $data = "POST\n" . $path . "\n" . $timestamp . "\n" . $nonce . "\n" . hash('sha256', $raw);
    $binary = base64_decode($signature, true);
    $ok = $binary !== false && openssl_verify($data, $binary, plan_pem($publicKey), OPENSSL_ALGO_SHA256) === 1;
    if (!$ok) relay_deny('签名不对，这个请求不是从激活的那台手机发出来的', 401, '套餐签名校验失败：' . $name, ['code' => 'signature']);
}

/* 带凭证的请求都要过这里：凭证 → 设备 → 签名。$kind 是这个入口认的凭证种类（access 或 refresh）。
 * 返回 plan_tokens 的一行，外加卡片的几个字段（card_id、card_expires、daily_limit、pubkey）。
 * 云端备份也用它：套餐凭证从 X-Plan-Token 里拿（不和备份自己的 Authorization 抢）。 */
function plan_auth(string $kind, string $raw): array {
    $token = relay_bearer();
    if ($token === '') relay_deny('缺少凭证', 401);
    return plan_check($token, $kind, $raw);
}

function plan_check(string $token, string $kind, string $raw): array {
    relay_migrate();
    $hash = plan_token_hash($token);
    $row = run('SELECT t.*, c.enabled, c.expires_at AS card_expires, c.name, c.code_hint, c.daily_limit,
            d.pubkey FROM plan_tokens t JOIN plan_cards c ON c.id = t.card_id
            LEFT JOIN plan_devices d ON d.card_id = t.card_id AND d.device = t.device WHERE t.token_hash = ?', [$hash])->fetch();
    if ($row === false) {
        $retired = run('SELECT card_id, family FROM plan_retired WHERE token_hash = ?', [$hash])->fetch();
        if ($retired !== false) {
            plan_conflict((int)$retired['card_id'], (string)$retired['family'], (string)$retired['card_id'] . ' ' . substr($hash, 0, 12));
            relay_deny('这份凭证已经用过了，请重新激活', 401, '', ['code' => 'replayed']);
        }
        relay_deny('凭证无效，请重新开通', 401, '', ['code' => 'invalid']);
    }
    if ((string)$row['kind'] !== $kind) {
        /* 刷新凭证只能用来换新的访问凭证。拿它直接调模型不是正版应用会做的事，按冲突处理。 */
        if ((string)$row['kind'] === 'refresh') plan_conflict((int)$row['card_id'], (string)$row['family'], '刷新凭证用在了 ' . $kind . ' 入口 ' . (string)$row['name']);
        relay_deny('凭证不对，请重新激活', 401, '', ['code' => 'wrong-kind']);
    }
    if (!(int)$row['enabled']) relay_deny('套餐已停用', 403, '', ['code' => 'disabled']);
    if ((int)$row['card_expires'] <= time()) relay_deny('套餐已到期', 403, '', ['code' => 'expired']);
    if ((int)$row['expires_at'] <= time()) relay_deny('这份凭证过期了，换一个新的', 401, '', ['code' => 'token-expired']);
    $device = plan_header('X-Plan-Device');
    if ($device === '' || !hash_equals((string)$row['device'], plan_device_mark($device))) {
        relay_deny('这张卡不是在这台设备上激活的', 401, '套餐凭证用在了别的设备上：' . (string)$row['name'] . '（' . (string)$row['code_hint'] . '）', ['code' => 'device']);
    }
    if ((string)$row['pubkey'] === '') relay_deny('这台设备还没有登记密钥，请重新激活', 401, '', ['code' => 'nokey']);
    plan_verify_signature((string)$row['pubkey'], $raw, (string)$row['name']);
    return $row;
}

/* ----------------------------------------------------------------------------------------------- */
/* 开通与换新凭证                                                                                     */

function plan_activate(): void {
    relay_cors();
    try {
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') relay_deny('方法不允许', 405);
        if (!via_https()) relay_deny('请通过 HTTPS 访问', 403);
        $body = relay_body(PLAN_MAX_BODY);
        $code = text($body['code'] ?? null);
        $device = text($body['deviceId'] ?? null);
        if (!relay_valid_code($code) || !relay_valid_device($device)) relay_deny('请求格式错误', 400);
        $publicKey = plan_check_pubkey(substr(text($body['publicKey'] ?? null), 0, 400));
        $config = relay_config();
        if (!$config['enabled'] || $config['base'] === '' || !$config['hasKey'] || $config['textModel'] === '') {
            relay_deny('套餐服务还没配置好，请稍后再试', 503);
        }
        $ip = client_ip();
        if (bucket_count('plan:' . $ip) >= PLAN_ACTIVATE_FAILURES) relay_deny('尝试次数过多，请稍后再试', 429);
        relay_migrate();
        $card = run('SELECT * FROM plan_cards WHERE code_hash = ?', [plan_code_hash($code)])->fetch();
        $now = time();
        $reason = $card === false ? '卡密不存在'
            : (!(int)$card['enabled'] ? '卡密已停用'
            : ((int)$card['expires_at'] <= $now
                ? ((int)$card['valid_days'] > 0 && (int)$card['activated_at'] === 0 ? '卡密过了最晚激活的时间' : '卡密已到期')
                : ''));
        if ($reason !== '') {
            bucket_hit('plan:' . $ip, PLAN_ACTIVATE_WINDOW);
            relay_deny($reason, 403, '套餐激活：' . $reason);
        }
        $mark = plan_device_mark($device);
        $bound = immediate(db(), function () use ($card, $mark, $now, $publicKey) {
            $id = (int)$card['id'];
            $known = run('SELECT pubkey FROM plan_devices WHERE card_id = ? AND device = ?', [$id, $mark])->fetch();
            if ($known) {
                /* 同一台设备：公钥没变就是原来的安装，接着用；变了说明应用重装过（系统密钥库里的密钥对跟着没了），
                   换上新公钥，旧公钥名下的凭证退掉——那把私钥已经不存在了。不用找管理员解绑 */
                if (!hash_equals((string)$known['pubkey'], $publicKey)) {
                    run('DELETE FROM plan_tokens WHERE card_id = ? AND device = ?', [$id, $mark]);
                    run('UPDATE plan_devices SET last_seen = ?, pubkey = ? WHERE card_id = ? AND device = ?', [$now, $publicKey, $id, $mark]);
                    return ['message' => '', 'rebound' => false, 'wait' => 0];
                }
                run('UPDATE plan_devices SET last_seen = ? WHERE card_id = ? AND device = ?', [$now, $id, $mark]);
                return ['message' => '', 'rebound' => false, 'wait' => 0];
            }
            $count = (int)run('SELECT COUNT(*) FROM plan_devices WHERE card_id = ?', [$id])->fetchColumn();
            if ($count < 1) {
                run('INSERT INTO plan_devices (card_id, device, first_seen, last_seen, pubkey) VALUES (?, ?, ?, ?, ?)',
                    [$id, $mark, $now, $now, $publicKey]);
                return ['message' => '', 'rebound' => false, 'wait' => 0];
            }
            /* 卡密已经绑在别的设备上：按后台设的间隔自助换机。换绑把旧设备的凭证全部退掉，旧的手机马上不能用；
               间隔设成 0 就维持旧行为（只能后台解绑）；两次换机隔得太近，更像同一份卡密被到处在用，告知还要等多久 */
            $gap = (int)relay_config()['rebindHours'];
            if ($gap <= 0) {
                return ['message' => '这张卡密已经绑在别的设备上，需要卖家解绑后才能激活这台手机', 'rebound' => false, 'wait' => 0];
            }
            $rebound = (int)$card['rebound_at'];
            $wait = $rebound > 0 ? max(0, $rebound + $gap * 3600 - $now) : 0;
            if ($wait > 0) {
                $hours = (int)ceil($wait / 3600);
                $message = $hours === 1
                    ? '这张卡密已经绑在别的设备上。1 小时后在这台手机上重新点「激活」就能换过来，急用联系卖家解绑'
                    : "这张卡密已经绑在别的设备上。{$hours} 小时后在这台手机上重新点「激活」就能换过来，急用联系卖家解绑";
                return ['message' => $message, 'rebound' => false, 'wait' => $wait];
            }
            run('DELETE FROM plan_devices WHERE card_id = ?', [$id]);
            run('DELETE FROM plan_tokens WHERE card_id = ?', [$id]);
            run('INSERT INTO plan_devices (card_id, device, first_seen, last_seen, pubkey) VALUES (?, ?, ?, ?, ?)',
                [$id, $mark, $now, $now, $publicKey]);
            run('UPDATE plan_cards SET rebound_at = ? WHERE id = ?', [$now, $id]);
            return ['message' => '', 'rebound' => true, 'wait' => 0];
        });
        if ($bound['message'] !== '') {
            bucket_hit('plan:' . $ip, PLAN_ACTIVATE_WINDOW);
            $extra = ['code' => 'device'];
            if ($bound['wait'] > 0) $extra['rebindAfter'] = (int)$bound['wait'];
            relay_deny($bound['message'], 409, '套餐激活：' . $bound['message'], $extra);
        }
        if ($bound['rebound']) {
            audit('api', '', '通过', '套餐自助换绑：' . (string)$card['name'] . '（' . (string)$card['code_hint'] . '）');
        }
        /* 「激活后 N 天有效」的卡：第一次激活时才把到期时间定下来。之后解绑再激活走不到这里，不会顺延。 */
        $expires = (int)$card['expires_at'];
        $start = (int)$card['valid_days'] > 0 && (int)$card['activated_at'] === 0;
        if ($start) $expires = $now + (int)$card['valid_days'] * 86400;
        immediate(db(), function () use ($card, $now, $expires, $start) {
            run('UPDATE plan_cards SET last_seen = ?, activated_at = CASE WHEN activated_at = 0 THEN ? ELSE activated_at END WHERE id = ?',
                [$now, $now, $card['id']]);
            if ($start) run('UPDATE plan_cards SET expires_at = ?, updated_at = ? WHERE id = ? AND activated_at = ?', [$expires, $now, $card['id'], $now]);
        });
        $tokens = plan_issue((int)$card['id'], $mark, bin2hex(random_bytes(16)), $expires, true);
        $card['expires_at'] = $expires;
        audit('admin', '', '通过', '套餐激活：' . $card['name'] . '（' . $card['code_hint'] . '）');
        json_out(plan_public($card) + $tokens);
    } catch (\InvalidArgumentException $error) {
        relay_deny($error->getMessage(), (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Plan activate failed: ' . get_class($error) . ' ' . $error->getMessage());
        relay_deny('服务暂不可用', 503);
    }
}

/* 换一对新的凭证。请求带的是刷新凭证（Authorization），它每用一次就作废 */
function plan_validate(): void {
    relay_cors();
    try {
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') relay_deny('方法不允许', 405);
        if (!via_https()) relay_deny('请通过 HTTPS 访问', 403);
        $raw = relay_raw(PLAN_MAX_BODY);
        $row = plan_auth('refresh', $raw);
        $card = ['id' => (int)$row['card_id'], 'expires_at' => (int)$row['card_expires'], 'daily_limit' => $row['daily_limit']];
        $tokens = plan_issue($card['id'], (string)$row['device'], (string)$row['family'], $card['expires_at'], true);
        immediate(db(), function () use ($card) {
            run('UPDATE plan_cards SET last_seen = ? WHERE id = ?', [time(), $card['id']]);
        });
        json_out(plan_public($card) + $tokens);
    } catch (\InvalidArgumentException $error) {
        relay_deny($error->getMessage(), (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Plan validate failed: ' . get_class($error) . ' ' . $error->getMessage());
        relay_deny('服务暂不可用', 503);
    }
}

/* ----------------------------------------------------------------------------------------------- */
/* 转发模型                                                                                          */

function relay_has_image(array $messages): bool {
    foreach ($messages as $message) {
        $content = $message['content'] ?? null;
        if (!is_array($content)) continue;
        foreach ($content as $part) {
            if (is_array($part) && ($part['type'] ?? '') === 'image_url') return true;
        }
    }
    return false;
}

/* 只把白名单里的字段转给上游：model 由本站定，stream 关掉（一次拿回完整结果），其余的一律不带。
 * 最大输出 Token：后台填的数是上限，客户端要得再多也只给到这儿；后台没填就用 RELAY_MAX_TOKENS_DEFAULT。 */
function relay_upstream_payload(array $body, array $config): array {
    $payload = [];
    foreach (RELAY_FIELDS as $field) {
        if (!array_key_exists($field, $body)) continue;
        $payload[$field] = $body[$field];
    }
    $messages = $payload['messages'] ?? null;
    if (!is_array($messages) || !$messages) throw new \InvalidArgumentException('请求格式错误', 400);
    foreach ($messages as $message) {
        if (!is_array($message) || !isset($message['role'], $message['content'])) throw new \InvalidArgumentException('请求格式错误', 400);
    }
    $model = relay_has_image($messages) ? $config['visionModel'] : '';
    $payload['model'] = $model !== '' ? $model : $config['textModel'];
    $payload['stream'] = false;
    if ($config['temperature'] !== '') $payload['temperature'] = (float)$config['temperature'];
    $cap = (int)$config['maxTokens'] > 0 ? (int)$config['maxTokens'] : RELAY_MAX_TOKENS_DEFAULT;
    $asked = (int)($payload['max_tokens'] ?? 0);
    $payload['max_tokens'] = max(1, min($cap, $asked > 0 ? $asked : $cap));
    return $payload;
}

/* 记一次成功的调用（上游给了结果才算）。$usage 是上游应答里的 usage，没有就只记次数 */
function plan_record_usage(int $cardId, $usage): void {
    $prompt = is_array($usage) ? max(0, (int)($usage['prompt_tokens'] ?? 0)) : 0;
    $completion = is_array($usage) ? max(0, (int)($usage['completion_tokens'] ?? 0)) : 0;
    immediate(db(), function () use ($cardId, $prompt, $completion) {
        $day = plan_day();
        run('INSERT OR IGNORE INTO plan_usage (card_id, day, requests, prompt_tokens, completion_tokens) VALUES (?, ?, 0, 0, 0)', [$cardId, $day]);
        run('UPDATE plan_usage SET requests = requests + 1, prompt_tokens = prompt_tokens + ?, completion_tokens = completion_tokens + ?
            WHERE card_id = ? AND day = ?', [$prompt, $completion, $cardId, $day]);
    });
}

function relay_post(string $url, string $key, array $payload, int $timeout = 120): array {
    $body = json_encode($payload, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES);
    $ch = curl_init($url);
    curl_setopt_array($ch, [
        CURLOPT_POST => true,
        CURLOPT_POSTFIELDS => $body,
        CURLOPT_HTTPHEADER => ['Content-Type: application/json', 'Authorization: Bearer ' . $key],
        CURLOPT_RETURNTRANSFER => true,
        CURLOPT_CONNECTTIMEOUT => 10,
        CURLOPT_TIMEOUT => $timeout,
        CURLOPT_FOLLOWLOCATION => false,
    ]);
    $text = curl_exec($ch);
    $status = (int)curl_getinfo($ch, CURLINFO_HTTP_CODE);
    $error = curl_error($ch);
    curl_close($ch);
    return [$status, is_string($text) ? $text : '', $error];
}

function relay_sse(array $answer): void {
    /* 客户端要了流式：上游一次拿回完整结果，这里把它包成一条 SSE。 */
    $message = $answer['choices'][0]['message'] ?? [];
    $delta = [];
    if (isset($message['content']) && is_string($message['content']) && $message['content'] !== '') {
        $delta['content'] = $message['content'];
    }
    if (isset($message['reasoning_content']) && is_string($message['reasoning_content']) && $message['reasoning_content'] !== '') {
        $delta['reasoning_content'] = $message['reasoning_content'];
    }
    $chunk = ['id' => $answer['id'] ?? 'relay', 'object' => 'chat.completion.chunk', 'model' => $answer['model'] ?? '',
        'choices' => [['index' => 0, 'delta' => $delta, 'finish_reason' => 'stop']]];
    if (isset($answer['usage'])) $chunk['usage'] = $answer['usage'];
    header('Content-Type: text/event-stream; charset=utf-8');
    header('Cache-Control: no-store');
    header('X-Accel-Buffering: no');
    echo 'data: ' . json_encode($chunk, JSON_UNESCAPED_UNICODE | JSON_UNESCAPED_SLASHES) . "\n\n";
    echo "data: [DONE]\n\n";
    exit;
}

function relay_chat(): void {
    relay_cors();
    try {
        if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') relay_deny('方法不允许', 405);
        if (!via_https()) relay_deny('请通过 HTTPS 访问', 403);
        $raw = relay_raw(RELAY_MAX_BODY);
        $row = plan_auth('access', $raw);
        $config = relay_config();
        if (!$config['enabled']) relay_deny('套餐服务还没启用', 503);
        if ($config['base'] === '' || $config['textModel'] === '' || !$config['hasKey']) relay_deny('套餐服务还没配置好', 503);
        $cardId = (int)$row['card_id'];
        $limit = plan_daily_limit($row);
        $used = plan_used($cardId, plan_day());
        /* 每日的额度放进应答头，应用据此显示“今天用了多少” */
        $quota = ['X-Plan-Limit' => (string)$limit, 'X-Plan-Used' => (string)$used, 'X-Plan-Remaining' => (string)max(0, $limit - $used)];
        if (bucket_count('relay:' . substr($row['token_hash'], 0, 24)) >= RELAY_LIMIT) relay_deny('请求过于频繁，请稍后再试', 429);
        $body = relay_json($raw);
        $payload = relay_upstream_payload($body, $config);
        $wantStream = isset($body['stream']) && $body['stream'] === true;
        if ($limit > 0 && $used >= $limit) {
            $wait = plan_seconds_to_midnight();
            relay_deny('今天的 ' . $limit . ' 次已经用完了，北京时间 0 点恢复', 429,
                '套餐达到每日上限：' . $row['name'], ['code' => 'limit', 'limit' => $limit, 'used' => $used, 'retryAfter' => $wait],
                $quota + ['Retry-After' => (string)$wait]);
        }
        [$status, $text, $error] = relay_post($config['base'] . '/chat/completions', relay_upstream_key(), $payload);
        if ($error !== '') {
            relay_deny('连不上模型服务，请稍后再试', 502, '中转：上游连接失败 ' . mb_substr($error, 0, 120, 'UTF-8'));
        }
        if ($status < 200 || $status >= 300) {
            $detail = '';
            $decoded = json_decode($text, true);
            if (is_array($decoded) && isset($decoded['error']['message'])) $detail = (string)$decoded['error']['message'];
            error_log('Relay upstream ' . $status . ': ' . substr($detail, 0, 200));
            $keep = in_array($status, [400, 401, 403, 404, 429], true) ? $status : 502;
            relay_deny('模型服务暂时不可用（' . $status . '）', $keep, '中转：上游返回 ' . $status);
        }
        $answer = json_decode($text, true);
        if (!is_array($answer)) relay_deny('模型服务返回的内容看不懂', 502);
        plan_record_usage($cardId, $answer['usage'] ?? null);
        bucket_hit('relay:' . substr($row['token_hash'], 0, 24), RELAY_WINDOW);
        run('UPDATE plan_tokens SET last_seen = ? WHERE token_hash = ?', [time(), $row['token_hash']]);
        foreach (['X-Plan-Used' => (string)($used + 1), 'X-Plan-Remaining' => (string)max(0, $limit - $used - 1)] as $name => $value) {
            $quota[$name] = $value;
        }
        foreach ($quota as $name => $value) header($name . ': ' . $value);
        if ($wantStream) relay_sse($answer);
        header('Content-Type: application/json; charset=utf-8');
        header('Cache-Control: no-store');
        echo $text;
        exit;
    } catch (\InvalidArgumentException $error) {
        relay_deny($error->getMessage(), (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Relay failed: ' . get_class($error) . ' ' . $error->getMessage());
        relay_deny('服务暂不可用', 503);
    }
}

/* ----------------------------------------------------------------------------------------------- */
/* 后台                                                                                              */

function relay_base_ok(string $url): bool {
    /* 正式环境必须是 https；本机调试允许 127.0.0.1 / localhost 的 http。 */
    if (preg_match('#^https://[^\s]+$#', $url)) return true;
    return (bool)preg_match('#^http://(127\.0\.0\.1|localhost)(:\d+)?(/|$)#', $url);
}

function relay_save(): void {
    $base = rtrim(text($_POST['base'] ?? null), '/');
    $publicBase = rtrim(text($_POST['publicBase'] ?? null), '/');
    $key = text($_POST['key'] ?? null);
    $textModel = text($_POST['textModel'] ?? null);
    $visionModel = text($_POST['visionModel'] ?? null);
    $temperature = text($_POST['temperature'] ?? null);
    $maxTokens = text($_POST['maxTokens'] ?? null);
    $dailyLimit = text($_POST['dailyLimit'] ?? '');
    $rebindHours = text($_POST['rebindHours'] ?? '');
    $enabled = text($_POST['enabled'] ?? '') === '1' ? '1' : '';
    if ($base === '' || !relay_base_ok($base)) throw new \InvalidArgumentException('接口地址必须是 https 开头');
    if ($textModel === '' || strlen($textModel) > 80) throw new \InvalidArgumentException('请填写文本模型名');
    if (strlen($visionModel) > 80) throw new \InvalidArgumentException('识图模型名过长');
    if ($publicBase !== '' && !relay_base_ok($publicBase)) throw new \InvalidArgumentException('对外接口地址必须是 https 开头');
    if ($key !== '' && (strlen($key) < 8 || strlen($key) > 512)) throw new \InvalidArgumentException('API Key 长度不对');
    if ($temperature !== '') {
        if (!is_numeric($temperature) || (float)$temperature < 0 || (float)$temperature > 2) throw new \InvalidArgumentException('温度需在 0 到 2 之间');
    }
    if ($maxTokens !== '') {
        if (!ctype_digit($maxTokens) || (int)$maxTokens < 1 || (int)$maxTokens > 131072) throw new \InvalidArgumentException('最大 Token 需为 1 到 131072 的整数');
    }
    /* 每张卡每天最多调用多少次：不填用默认的 200，0 是不限 */
    if ($dailyLimit !== '' && (!ctype_digit($dailyLimit) || (int)$dailyLimit > 1000000)) throw new \InvalidArgumentException('每日调用上限需为 0 到 1000000 的整数（0 表示不限）');
    $dailyLimit = (string)($dailyLimit === '' ? RELAY_DAILY_LIMIT_DEFAULT : (int)$dailyLimit);
    /* 两次自助换机最少隔多少小时：不填用默认的 24，0 是不许自助换机 */
    if ($rebindHours !== '' && (!ctype_digit($rebindHours) || (int)$rebindHours > 87600)) throw new \InvalidArgumentException('换机间隔需为 0 到 87600 的整数（0 表示不许自助换机）');
    $rebindHours = (string)($rebindHours === '' ? PLAN_REBIND_HOURS_DEFAULT : (int)$rebindHours);
    if ($enabled === '1' && $key === '' && setting_get('relay_key_box') === null) throw new \InvalidArgumentException('启用前请填写上游 API Key');
    immediate(db(), function () use ($base, $publicBase, $key, $textModel, $visionModel, $temperature, $maxTokens, $dailyLimit, $rebindHours, $enabled) {
        setting_set('relay_base', $base);
        setting_set('relay_public_base', $publicBase);
        setting_set('relay_text_model', $textModel);
        setting_set('relay_vision_model', $visionModel);
        setting_set('relay_temperature', $temperature);
        setting_set('relay_max_tokens', $maxTokens);
        setting_set('relay_daily_limit', $dailyLimit);
        setting_set('plan_rebind_hours', $rebindHours);
        setting_set('relay_enabled', $enabled);
        setting_set('relay_updated_at', (string)time());
        if ($key !== '') {
            setting_set('relay_key_box', base64_encode(seal($key, derived('relay-upstream-key'))));
            setting_set('relay_key_hint', '••••' . substr($key, -4));
            setting_set('relay_key_changed', (string)time());
        }
        audit('admin', '', '通过', '保存 AI 中转设置');
    });
}

function relay_test(): array {
    $config = relay_config();
    if ($config['base'] === '' || $config['textModel'] === '' || !$config['hasKey']) {
        throw new \InvalidArgumentException('请先保存接口地址、Key 和文本模型');
    }
    $started = microtime(true);
    [$status, $text, $error] = relay_post($config['base'] . '/chat/completions', relay_upstream_key(), [
        'model' => $config['textModel'],
        'messages' => [['role' => 'user', 'content' => '回复“好”一个字。']],
        'max_tokens' => 8,
        'stream' => false,
    ], 30);
    $latency = (int)round((microtime(true) - $started) * 1000);
    if ($error !== '') throw new \InvalidArgumentException('连不上：' . mb_substr($error, 0, 160, 'UTF-8'));
    $answer = json_decode($text, true);
    if ($status < 200 || $status >= 300) {
        $detail = is_array($answer) && isset($answer['error']['message']) ? (string)$answer['error']['message'] : 'HTTP ' . $status;
        throw new \InvalidArgumentException('上游返回 ' . $status . '：' . mb_substr($detail, 0, 160, 'UTF-8'));
    }
    $reply = is_array($answer) ? (string)($answer['choices'][0]['message']['content'] ?? '') : '';
    audit('admin', '', '通过', '测试 AI 中转：' . $config['textModel']);
    return ['status' => $status, 'latency' => $latency, 'model' => $config['textModel'], 'reply' => mb_substr($reply, 0, 80, 'UTF-8')];
}

function plan_schedule(): array {
    $note = text($_POST['note'] ?? null);
    $when = str_replace('T', ' ', text($_POST['expires'] ?? null));
    $expires = \DateTimeImmutable::createFromFormat('!Y-m-d H:i', $when);
    if (strlen($note) > 2000) throw new \InvalidArgumentException('备注最多 2000 字节');
    if (!$expires || $expires->format('Y-m-d H:i') !== $when) throw new \InvalidArgumentException('请填写有效的到期时间');
    return [$note, $expires->getTimestamp(), text($_POST['enabled'] ?? '') === '1' ? 1 : 0];
}

function plan_card_name(): string {
    $name = text($_POST['name'] ?? null);
    if ($name === '' || strlen($name) > 200) throw new \InvalidArgumentException('请填写名称（最多 200 字节）');
    return $name;
}

/* 单张卡的每日上限：表单里的 dailyLimit，留空或 0 是跟随全局 */
function plan_own_limit(): int {
    $own = text($_POST['dailyLimit'] ?? '');
    if ($own !== '' && (!ctype_digit($own) || (int)$own > 1000000)) throw new \InvalidArgumentException('每日调用上限需为 0 到 1000000 的整数（留空或 0 跟随全局）');
    return (int)$own;
}

/* 这张卡怎么到期：表单里的 validDays，留空或 0 是按到期时间；大于 0 是第一次激活后这么多天 */
function plan_valid_days(): int {
    $days = text($_POST['validDays'] ?? '');
    if ($days === '' || $days === '0') return 0;
    if (!ctype_digit($days) || (int)$days > 3650) throw new \InvalidArgumentException('有效天数需为 0 到 3650 的整数（0 表示按到期时间）');
    return (int)$days;
}

function plan_create(): array {
    [$note, $expires, $enabled] = plan_schedule();
    $name = plan_card_name();
    $own = plan_own_limit();
    $valid = plan_valid_days();
    if ($valid > 0 && $expires <= time()) throw new \InvalidArgumentException('最晚激活时间要在现在之后');
    $code = text($_POST['code'] ?? null);
    if ($code === '') $code = 'SG-' . bin2hex(random_bytes(16));
    if (!relay_valid_code($code) || strlen($code) < 16) {
        throw new \InvalidArgumentException('卡密需为 16 到 128 个字母、数字、横线或下划线，留空则自动生成');
    }
    relay_migrate();
    $id = immediate(db(), function () use ($code, $name, $note, $expires, $enabled, $own, $valid) {
        if (run('SELECT 1 FROM plan_cards WHERE code_hash = ?', [plan_code_hash($code)])->fetch()) {
            throw new \InvalidArgumentException('卡密已存在');
        }
        run('INSERT INTO plan_cards (code_hash, code_hint, code_box, name, note, expires_at, enabled, created_at, updated_at, revision, daily_limit, valid_days)
            VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
            [plan_code_hash($code), plan_code_hint($code),
                base64_encode(seal($code, derived('plan-code-key'))), $name, $note, $expires, $enabled,
                time(), time(), bin2hex(random_bytes(16)), $own, $valid]);
        return (int)db()->lastInsertId();
    });
    audit('admin', '', '通过', '创建套餐卡密 ' . $name);
    return ['id' => $id, 'code' => $code];
}

function plan_create_many(): array {
    [$note, $expires, $enabled] = plan_schedule();
    $valid = plan_valid_days();
    if ($valid > 0 && $expires <= time()) throw new \InvalidArgumentException('最晚激活时间要在现在之后');
    $names = array_values(array_filter(array_map('trim', preg_split('/[,，、;；\r\n]+/u', text($_POST['names'] ?? null))),
        function ($name) { return $name !== ''; }));
    $count = text($_POST['count'] ?? '');
    $batch = false;
    if (!$names) {
        /* 不写使用对象时按数量生成：给发卡平台备货用，名称是「前缀-序号」 */
        if (!ctype_digit($count) || (int)$count < 1 || (int)$count > PLAN_BATCH_MOST) {
            throw new \InvalidArgumentException('请填写使用对象（逗号分隔），或填写 1 到 ' . PLAN_BATCH_MOST . ' 的数量');
        }
        $prefix = text($_POST['prefix'] ?? '');
        if ($prefix === '') $prefix = '寄售';
        if (strlen($prefix) > 60) throw new \InvalidArgumentException('名称前缀最多 60 字节');
        $names = [];
        for ($i = 1; $i <= (int)$count; $i++) $names[] = $prefix . '-' . str_pad((string)$i, 3, '0', STR_PAD_LEFT);
        $batch = true;
    }
    if (count($names) > PLAN_BATCH_MOST) throw new \InvalidArgumentException('一次最多批量新增 ' . PLAN_BATCH_MOST . ' 个');
    foreach ($names as $name) if (strlen($name) > 200) throw new \InvalidArgumentException('名称最多 200 字节');
    relay_migrate();
    $rows = immediate(db(), function () use ($names, $note, $expires, $enabled, $valid) {
        $made = [];
        $now = time();
        foreach ($names as $name) {
            $code = 'SG-' . bin2hex(random_bytes(16));
            run('INSERT INTO plan_cards (code_hash, code_hint, code_box, name, note, expires_at, enabled, created_at, updated_at, revision, valid_days)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
                [plan_code_hash($code), plan_code_hint($code),
                    base64_encode(seal($code, derived('plan-code-key'))), $name, $note, $expires, $enabled,
                    $now, $now, bin2hex(random_bytes(16)), $valid]);
            $made[] = ['id' => (int)db()->lastInsertId(), 'name' => $name, 'code' => $code];
        }
        return $made;
    });
    audit('admin', '', '通过', ($batch ? '生成寄售卡密 ' : '批量创建套餐卡密 ') . count($rows) . ' 个');
    return ['rows' => $rows, 'validDays' => $valid];
}

function plan_ids(string $raw, int $most = 200): array {
    $ids = [];
    foreach (explode(',', $raw) as $piece) {
        $id = (int)trim($piece);
        if ($id > 0) $ids[$id] = $id;
    }
    if (!$ids) throw new \InvalidArgumentException('请先勾选卡密');
    if (count($ids) > $most) throw new \InvalidArgumentException('一次最多操作 ' . $most . ' 个');
    return array_values($ids);
}

function plan_by_id(): array {
    $id = filter_var($_POST['id'] ?? ($_GET['id'] ?? null), FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
    $card = $id === false ? false : run('SELECT * FROM plan_cards WHERE id = ?', [$id])->fetch();
    if ($card === false) throw new \InvalidArgumentException('卡密不存在');
    return $card;
}

function plan_update(): void {
    [$note, $expires, $enabled] = plan_schedule();
    $name = plan_card_name();
    $own = plan_own_limit();
    $valid = plan_valid_days();
    relay_migrate();
    immediate(db(), function () use ($name, $note, $expires, $enabled, $own, $valid) {
        $card = plan_by_id();
        if (!hash_equals($card['revision'], text($_POST['revision'] ?? null))) throw new \InvalidArgumentException('该卡密已被修改，请刷新后重试');
        /* 还没激活过的「激活后 N 天」卡：表单里的到期时间是最晚激活时间。已经激活过的改天数不会顺延 */
        if ($valid > 0 && (int)$card['activated_at'] === 0 && $expires <= time()) throw new \InvalidArgumentException('最晚激活时间要在现在之后');
        run('UPDATE plan_cards SET name = ?, note = ?, expires_at = ?, enabled = ?, daily_limit = ?, valid_days = ?, updated_at = ?, revision = ? WHERE id = ?',
            [$name, $note, $expires, $enabled, $own, $valid, time(), bin2hex(random_bytes(16)), $card['id']]);
        if ($enabled === 0) run('DELETE FROM plan_tokens WHERE card_id = ?', [$card['id']]);
        audit('admin', '', '通过', '修改套餐卡密 ' . $name);
    });
}

function plan_delete(): void {
    relay_migrate();
    immediate(db(), function () {
        $card = plan_by_id();
        if (!hash_equals($card['revision'], text($_POST['revision'] ?? null))) throw new \InvalidArgumentException('该卡密已被修改，请刷新后重试');
        run('DELETE FROM plan_cards WHERE id = ?', [$card['id']]);
        audit('admin', '', '通过', '删除套餐卡密 ' . $card['name']);
    });
}

function plan_set_enabled(): void {
    $enabled = text($_POST['enabled'] ?? '') === '1' ? 1 : 0;
    $ids = plan_ids(text($_POST['ids'] ?? null));
    relay_migrate();
    immediate(db(), function () use ($ids, $enabled) {
        $found = run('SELECT id, name, revision FROM plan_cards WHERE id IN (' . implode(', ', array_fill(0, count($ids), '?')) . ')', $ids)->fetchAll();
        if (!$found) throw new \InvalidArgumentException('卡密不存在');
        $now = time();
        foreach ($found as $card) {
            run('UPDATE plan_cards SET enabled = ?, updated_at = ?, revision = ? WHERE id = ?',
                [$enabled, $now, bin2hex(random_bytes(16)), $card['id']]);
            if (!$enabled) run('DELETE FROM plan_tokens WHERE card_id = ?', [$card['id']]);
        }
    });
    audit('admin', '', '通过', ($enabled ? '批量启用套餐卡密 ' : '批量停用套餐卡密 ') . count($ids) . ' 个');
}

function plan_reveal(): array {
    $card = plan_by_id();
    audit('admin', '', '通过', '查看套餐卡密 ' . $card['name']);
    return ['code' => unseal(base64_decode((string)$card['code_box'], true), derived('plan-code-key'))];
}

function plan_devices(): array {
    $card = plan_by_id();
    return ['card' => ['id' => $card['id'], 'name' => $card['name']],
        'rows' => run('SELECT device, first_seen, last_seen FROM plan_devices WHERE card_id = ? ORDER BY last_seen DESC', [$card['id']])->fetchAll()];
}

function plan_forget(): void {
    $card = plan_by_id();
    $device = text($_POST['device'] ?? null);
    if (!preg_match('/^[0-9a-f]{64}$/D', $device)) throw new \InvalidArgumentException('设备标识无效');
    immediate(db(), function () use ($card, $device) {
        run('DELETE FROM plan_devices WHERE card_id = ? AND device = ?', [$card['id'], $device]);
        run('DELETE FROM plan_tokens WHERE card_id = ? AND device = ?', [$card['id'], $device]);
    });
    audit('admin', '', '通过', '解绑套餐设备 ' . $card['name'] . ' ' . substr($device, 0, 12));
}

function plan_list(): array {
    $q = text($_GET['q'] ?? null);
    $status = text($_GET['status'] ?? null);
    $where = [];
    $parameters = [];
    if ($q !== '') {
        $where[] = '(name LIKE ? OR note LIKE ? OR code_hint LIKE ?)';
        $like = '%' . strtr($q, ['%' => '\\%', '_' => '\\_']) . '%';
        array_push($parameters, $like, $like, $like);
    }
    $now = time();
    if ($status === 'active') $where[] = 'enabled = 1 AND expires_at > ' . $now;
    elseif ($status === 'expired') $where[] = 'expires_at <= ' . $now;
    elseif ($status === 'disabled') $where[] = 'enabled = 0';
    elseif ($status === 'unused') $where[] = 'activated_at = 0';
    $clause = $where ? ' WHERE ' . implode(' AND ', $where) : '';
    $page = max(1, (int)($_GET['page'] ?? 1));
    $total = (int)run('SELECT COUNT(*) FROM plan_cards' . $clause, $parameters)->fetchColumn();
    /* 顺带带出今天和最近 7 天各调了多少次 */
    $rows = run('SELECT c.*, (SELECT COUNT(*) FROM plan_devices d WHERE d.card_id = c.id) AS devices,
        (SELECT requests FROM plan_usage u WHERE u.card_id = c.id AND u.day = ?) AS today,
        (SELECT SUM(requests) FROM plan_usage u WHERE u.card_id = c.id AND u.day >= ?) AS week
        FROM plan_cards c' . $clause . ' ORDER BY c.id DESC LIMIT ? OFFSET ?',
        array_merge([plan_day($now), plan_day($now - 6 * 86400)], $parameters, [25, ($page - 1) * 25]))->fetchAll();
    foreach ($rows as &$row) {
        unset($row['code_hash'], $row['code_box']);
        $row['status'] = !(int)$row['enabled'] ? 'disabled' : ((int)$row['expires_at'] <= $now ? 'expired' : 'active');
        $row['today'] = (int)$row['today'];
        $row['week'] = (int)$row['week'];
        $row['limit'] = plan_daily_limit($row);
    }
    unset($row);
    return ['rows' => $rows, 'total' => $total, 'page' => $page, 'dailyLimit' => (int)relay_config()['dailyLimit']];
}

function plan_export(): array {
    $q = text($_GET['q'] ?? null);
    $status = text($_GET['status'] ?? null);
    $where = [];
    $parameters = [];
    if ($q !== '') {
        $where[] = '(name LIKE ? OR note LIKE ? OR code_hint LIKE ?)';
        $like = '%' . strtr($q, ['%' => '\\%', '_' => '\\_']) . '%';
        array_push($parameters, $like, $like, $like);
    }
    $now = time();
    if ($status === 'active') $where[] = 'enabled = 1 AND expires_at > ' . $now;
    elseif ($status === 'expired') $where[] = 'expires_at <= ' . $now;
    elseif ($status === 'disabled') $where[] = 'enabled = 0';
    elseif ($status === 'unused') $where[] = 'activated_at = 0';
    $clause = $where ? ' WHERE ' . implode(' AND ', $where) : '';
    $rows = run('SELECT c.*, (SELECT requests FROM plan_usage u WHERE u.card_id = c.id AND u.day = ?) AS today
        FROM plan_cards c' . $clause . ' ORDER BY c.id DESC LIMIT 2000', array_merge([plan_day($now)], $parameters))->fetchAll();
    $key = derived('plan-code-key');
    foreach ($rows as &$row) {
        $row['code'] = unseal(base64_decode((string)$row['code_box'], true), $key);
        unset($row['code_hash'], $row['code_box']);
        $row['status'] = !(int)$row['enabled'] ? 'disabled' : ((int)$row['expires_at'] <= $now ? 'expired' : 'active');
        $row['today'] = (int)$row['today'];
        $row['limit'] = plan_daily_limit($row);
    }
    unset($row);
    audit('admin', '', '通过', '导出套餐卡密 ' . count($rows) . ' 个');
    return ['rows' => $rows];
}

function relay_state(): array {
    relay_migrate();
    $now = time();
    $counts = db()->query('SELECT COUNT(*) AS total,
        SUM(enabled = 1 AND expires_at > ' . $now . ') AS active,
        SUM(expires_at <= ' . $now . ') AS expired,
        SUM(activated_at = 0) AS unused,
        SUM(last_seen >= ' . ($now - 86400) . ') AS seen FROM plan_cards')->fetch();
    return [
        'config' => relay_config(),
        'defaults' => ['publicBase' => PLAN_DEFAULT_PUBLIC_BASE],
        'cards' => ['total' => (int)$counts['total'], 'active' => (int)$counts['active'],
            'expired' => (int)$counts['expired'], 'unused' => (int)$counts['unused'], 'seen' => (int)$counts['seen']],
        'todayCalls' => (int)run('SELECT COALESCE(SUM(requests), 0) FROM plan_usage WHERE day = ?', [plan_day($now)])->fetchColumn(),
    ];
}

function relay_admin(): void {
    admin_gate(true);
    try {
        if ($_SERVER['REQUEST_METHOD'] === 'GET') {
            admin_require();
            $view = text($_GET['view'] ?? 'relay');
            if ($view === 'cards') $data = plan_list();
            elseif ($view === 'export') $data = plan_export();
            elseif ($view === 'devices') $data = plan_devices();
            else $data = relay_state();
            json_out(['ok' => true, 'data' => $data]);
        }
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_out(['ok' => false, 'message' => '方法不允许'], 405);
        admin_csrf();
        admin_require();
        $action = text($_POST['action'] ?? null);
        $extra = [];
        if ($action === 'relay_save') relay_save();
        elseif ($action === 'relay_test') $extra = relay_test();
        elseif ($action === 'plan_create') $extra = plan_create();
        elseif ($action === 'plan_create_many') $extra = plan_create_many();
        elseif ($action === 'plan_update') plan_update();
        elseif ($action === 'plan_delete') plan_delete();
        elseif ($action === 'plan_enable') plan_set_enabled();
        elseif ($action === 'plan_reveal') $extra = plan_reveal();
        elseif ($action === 'plan_forget') plan_forget();
        else throw new \InvalidArgumentException('操作不存在');
        json_out(['ok' => true] + $extra);
    } catch (\InvalidArgumentException $error) {
        json_out(['ok' => false, 'message' => $error->getMessage()], (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Relay admin failed: ' . get_class($error) . ' ' . $error->getMessage());
        json_out(['ok' => false, 'message' => '保存或查询失败，请检查服务端存储'], 503);
    }
}

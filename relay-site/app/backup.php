<?php
declare(strict_types=1);
namespace License;

/* 拾光的云端备份：客户端把数据打包、加密后上传，服务器只存密文。
 *
 * 用户身份来自客户端手里的备份密钥：每个请求带 X-Backup-Id（由密钥派生的编号）和 Authorization: Bearer <凭证>
 * （同样由密钥派生）。服务器只存凭证的哈希，没有任何能解开备份的东西；后台也只能看到时间、大小，不能看内容。
 *
 *   POST /api/backup/bind.php       第一次来：按编号建一个“保险箱”；之后验证凭证
 *   POST /api/backup/list.php       这个用户的备份列表
 *   POST /api/backup/upload.php     传一段密文（头里带 X-Backup-Upload、X-Backup-Part）
 *   POST /api/backup/commit.php     各段传完后合并成一份，核对长度和 SHA-256
 *   POST /api/backup/download.php   取回一份
 *   POST /api/backup/delete.php     删一份，或者全部
 *   GET/POST /relay-api.php         后台里「云端备份」那一页的数据（view=backup / action=backup_*）
 *
 * 密文放在 storage/backup/v/<随机编号>/ 下，文件名以 .php 结尾、开头一行 <?php exit; ?>：
 * 万一 nginx 放行了 storage 目录，直接访问也只会得到一个空页。上传中的分段放在 storage/backup/tmp/。
 * 保留份数、每个用户的空间、全站空间在后台改；暂停上传不影响取回。 */

require_once __DIR__ . '/relay.php';

const BACKUP_PART_MAX = 4 * 1024 * 1024;
const BACKUP_PARTS_MAX = 400;
const BACKUP_JSON_MAX = 8192;
const BACKUP_BIND_LIMIT = 20;
const BACKUP_BIND_WINDOW = 3600;
const BACKUP_CALL_LIMIT = 900;
const BACKUP_CALL_WINDOW = 600;
const BACKUP_FILE_GUARD = "<?php exit; ?>\n";

/* ----------------------------------------------------------------------------------------------- */
/* 表、设置、目录                                                                                    */

function backup_migrate(): void {
    static $done = false;
    if ($done) return;
    $db = db();
    $db->exec('CREATE TABLE IF NOT EXISTS backup_vaults (
        id TEXT PRIMARY KEY,
        auth_hash TEXT NOT NULL,
        dir TEXT NOT NULL UNIQUE,
        created_at INTEGER NOT NULL,
        last_seen INTEGER NOT NULL,
        uploads INTEGER NOT NULL DEFAULT 0,
        card_id INTEGER NOT NULL DEFAULT 0)');
    $db->exec('CREATE TABLE IF NOT EXISTS backup_objects (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        vault TEXT NOT NULL,
        name TEXT NOT NULL,
        size INTEGER NOT NULL,
        sha TEXT NOT NULL,
        fingerprint TEXT NOT NULL DEFAULT \'\',
        device TEXT NOT NULL DEFAULT \'\',
        created_at INTEGER NOT NULL,
        path TEXT NOT NULL)');
    $db->exec('CREATE INDEX IF NOT EXISTS backup_objects_vault ON backup_objects(vault, id)');
    /* 第一版建的表没有这一列：补上 */
    $columns = [];
    foreach ($db->query('PRAGMA table_info(backup_vaults)')->fetchAll() as $column) $columns[] = (string)$column['name'];
    if (!in_array('card_id', $columns, true)) $db->exec('ALTER TABLE backup_vaults ADD COLUMN card_id INTEGER NOT NULL DEFAULT 0');
    $done = true;
}

function backup_config(): array {
    $int = function (string $name, int $default, int $min, int $max): int {
        $value = setting_get($name);
        if ($value === null || $value === '' || !ctype_digit($value)) return $default;
        return max($min, min($max, (int)$value));
    };
    return [
        'keep' => $int('backup_keep', 10, 1, 200),
        'quotaMb' => $int('backup_quota_mb', 200, 10, 20480),
        'totalMb' => $int('backup_total_mb', 2048, 100, 204800),
        'enabled' => setting_get('backup_enabled') !== '0',
    ];
}

function backup_root(): string {
    return dirname(__DIR__) . '/storage/backup';
}

function backup_tmp(): string {
    return backup_root() . '/tmp';
}

function backup_ensure_dir(string $dir): void {
    if (!is_dir($dir) && !@mkdir($dir, 0750, true) && !is_dir($dir)) {
        throw new \RuntimeException('无法创建备份目录');
    }
    $index = $dir . '/index.html';
    if ($dir !== backup_tmp() && !is_file($index)) @file_put_contents($index, '');
}

function backup_real_path(string $relative): string {
    $root = backup_root();
    $path = $root . '/' . ltrim($relative, '/');
    $real = realpath($path);
    return is_string($real) && strpos($real, $root) === 0 ? $real : $path;
}

function backup_remove_tree(string $dir): void {
    if (!is_dir($dir)) return;
    $items = new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS), \RecursiveIteratorIterator::CHILD_FIRST);
    foreach ($items as $item) {
        if ($item->isDir()) @rmdir($item->getPathname());
        else @unlink($item->getPathname());
    }
    @rmdir($dir);
}

function backup_dir_bytes(string $dir): int {
    if (!is_dir($dir)) return 0;
    $bytes = 0;
    foreach (new \RecursiveIteratorIterator(new \RecursiveDirectoryIterator($dir, \FilesystemIterator::SKIP_DOTS)) as $item) {
        if ($item->isFile()) $bytes += (int)$item->getSize();
    }
    return $bytes;
}

/* 每小时最多清一次：超过一天没传完的分段 */
function backup_sweep_tmp(): void {
    if ((int)(setting_get('backup_tmp_swept') ?? 0) > time() - 3600) return;
    setting_set('backup_tmp_swept', (string)time());
    $root = backup_tmp();
    if (!is_dir($root)) return;
    foreach (scandir($root) ?: [] as $name) {
        $dir = $root . '/' . $name;
        if ($name[0] === '.' || !is_dir($dir)) continue;
        if ((int)@filemtime($dir) < time() - 86400) backup_remove_tree($dir);
    }
}

/* 只留最近 keep 份、总量不超过配额；最新的一份总是留着。返回删了几份 */
function backup_prune(string $vaultId, array $config): int {
    $removed = 0;
    $quota = $config['quotaMb'] * 1048576;
    immediate(db(), function () use ($vaultId, $config, $quota, &$removed) {
        $rows = run('SELECT id, size, path FROM backup_objects WHERE vault = ? ORDER BY id DESC', [$vaultId])->fetchAll();
        $count = 0;
        $bytes = 0;
        $full = false;
        foreach ($rows as $row) {
            $count++;
            $bytes += (int)$row['size'];
            $full = $full || $count > $config['keep'] || ($count > 1 && $bytes > $quota);
            if (!$full) continue;
            run('DELETE FROM backup_objects WHERE id = ?', [$row['id']]);
            @unlink(backup_real_path((string)$row['path']));
            $removed++;
        }
    });
    return $removed;
}

/* ----------------------------------------------------------------------------------------------- */
/* 公共入口的通用部分                                                                                */

function backup_cors(): void {
    header('Access-Control-Allow-Origin: *');
    header('Access-Control-Allow-Headers: authorization, content-type, x-backup-id, x-backup-upload, x-backup-part');
    header('Access-Control-Allow-Methods: POST, OPTIONS');
    header('Access-Control-Expose-Headers: x-backup-sha256');
    header('Access-Control-Max-Age: 86400');
    if (($_SERVER['REQUEST_METHOD'] ?? '') === 'OPTIONS') {
        http_response_code(204);
        exit;
    }
}

function backup_deny(string $message, int $status, string $detail = '', array $extra = []): void {
    if ($detail !== '') audit('api', '', '拒绝', $detail);
    json_out(['ok' => false, 'message' => $message] + $extra, $status);
}

function backup_header(string $name): string {
    $key = 'HTTP_' . strtoupper(str_replace('-', '_', $name));
    $value = text($_SERVER[$key] ?? null);
    if ($value === '' && function_exists('getallheaders')) {
        foreach (getallheaders() as $header => $raw) {
            if (strtolower((string)$header) === $name) $value = text($raw);
        }
    }
    return $value;
}

/** JSON 请求体里的一个字段：数字也当成文字（客户端的份数、长度是 JSON 数字，text() 只认字符串） */
function backup_field(array $body, string $name): string {
    $value = $body[$name] ?? null;
    if (is_int($value) || is_float($value)) return (string)$value;
    return is_string($value) ? trim($value) : '';
}

/** 只做方法和 HTTPS 的检查（请求体不是 JSON 的入口用它） */
function backup_gate(): void {
    if (($_SERVER['REQUEST_METHOD'] ?? '') !== 'POST') backup_deny('方法不允许', 405);
    if (!via_https()) backup_deny('请通过 HTTPS 访问', 403);
}

/** 请求开头都要过的检查：方法、HTTPS，再读出一个 JSON 请求体 */
function backup_body(): array {
    backup_gate();
    return relay_body(BACKUP_JSON_MAX);
}

/**
 * 云端备份要的套餐凭证：从 X-Plan-Token 头里拿（不和备份自己的 Authorization 抢），
 * 设备号和签名照样验（见 relay.php 的 plan_check）。没带、或者过期了，就回 403，
 * 应用据此提示去开通套餐。取回和删除不经过这里：到期之后也能拿回自己的数据。
 */
function backup_plan(string $raw): array {
    $token = backup_header('x-plan-token');
    if ($token === '') backup_deny('云端备份需要拾光套餐', 403, '', ['code' => 'need-plan']);
    return plan_check($token, 'access', $raw);
}

/** 找到请求对应的保险箱。编号不存在和凭证不对都回 401，不让人试探哪些编号存在 */
function backup_vault(): array {
    $id = backup_header('x-backup-id');
    $bearer = relay_bearer();
    if (!preg_match('/^[A-Za-z0-9_-]{43}$/D', $id) || $bearer === '') backup_deny('凭证不对', 401);
    backup_migrate();
    $vault = run('SELECT * FROM backup_vaults WHERE id = ?', [$id])->fetch();
    if ($vault === false || !hash_equals((string)$vault['auth_hash'], hash('sha256', $bearer))) {
        bucket_hit('backup-auth:' . client_ip(), BACKUP_BIND_WINDOW);
        backup_deny('凭证不对', 401, '云端备份：凭证不对');
    }
    $mark = substr(hash('sha256', $id), 0, 24);
    if (bucket_count('backup:' . $mark) >= BACKUP_CALL_LIMIT) backup_deny('请求太频繁，请稍后再试', 429);
    bucket_hit('backup:' . $mark, BACKUP_CALL_WINDOW);
    return $vault;
}

function backup_public(array $row): array {
    return [
        'id' => (string)$row['id'],
        'createdAt' => plan_iso((int)$row['created_at']),
        'size' => (int)$row['size'],
        'name' => (string)$row['name'],
        'device' => (string)$row['device'],
    ];
}

function backup_vault_public(array $vault, array $config, bool $created): array {
    $stats = run('SELECT COUNT(*) AS n, COALESCE(SUM(size), 0) AS bytes FROM backup_objects WHERE vault = ?', [$vault['id']])->fetch();
    return ['created' => $created, 'backups' => (int)$stats['n'], 'bytes' => (int)$stats['bytes'], 'keep' => $config['keep']];
}

/* ----------------------------------------------------------------------------------------------- */
/* 公共入口                                                                                          */

function backup_bind(): void {
    backup_cors();
    try {
        $raw = relay_raw(BACKUP_JSON_MAX);
        $plan = backup_plan($raw);
        $id = backup_header('x-backup-id');
        $bearer = relay_bearer();
        if (!preg_match('/^[A-Za-z0-9_-]{43}$/D', $id) || !preg_match('/^[A-Za-z0-9_-]{43}$/D', $bearer)) backup_deny('请求格式错误', 400);
        $config = backup_config();
        if (!$config['enabled']) backup_deny('云端备份暂停使用，请稍后再试', 503);
        backup_migrate();
        $ip = client_ip();
        if (bucket_count('backup-bind:' . $ip) >= BACKUP_BIND_LIMIT) backup_deny('操作太频繁，请稍后再试', 429);
        $now = time();
        $vault = run('SELECT * FROM backup_vaults WHERE id = ?', [$id])->fetch();
        $created = false;
        if ($vault === false) {
            bucket_hit('backup-bind:' . $ip, BACKUP_BIND_WINDOW);
            $dir = bin2hex(random_bytes(16));
            $cardId = (int)$plan['card_id'];
            immediate(db(), function () use ($id, $bearer, $dir, $now, $cardId) {
                run('INSERT OR IGNORE INTO backup_vaults (id, auth_hash, dir, created_at, last_seen, uploads, card_id) VALUES (?, ?, ?, ?, ?, 0, ?)',
                    [$id, hash('sha256', $bearer), $dir, $now, $now, $cardId]);
            });
            $vault = run('SELECT * FROM backup_vaults WHERE id = ?', [$id])->fetch();
            $created = true;
        } elseif (!hash_equals((string)$vault['auth_hash'], hash('sha256', $bearer))) {
            bucket_hit('backup-bind:' . $ip, BACKUP_BIND_WINDOW);
            backup_deny('凭证不对', 401, '云端备份：绑定被拒');
        }
        /* 之前是用别的卡绑的（续了费换了一张卡）：记成现在这张 */
        if ((int)$vault['card_id'] !== (int)$plan['card_id']) {
            run('UPDATE backup_vaults SET card_id = ? WHERE id = ?', [(int)$plan['card_id'], $id]);
            $vault['card_id'] = (int)$plan['card_id'];
        }
        run('UPDATE backup_vaults SET last_seen = ? WHERE id = ?', [$now, $id]);
        json_out(['ok' => true, 'vault' => backup_vault_public($vault, $config, $created)]);
    } catch (\InvalidArgumentException $error) {
        backup_deny($error->getMessage(), (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Backup bind failed: ' . get_class($error) . ' ' . $error->getMessage());
        backup_deny('服务暂不可用', 503);
    }
}

function backup_list(): void {
    backup_cors();
    try {
        backup_body();
        $vault = backup_vault();
        $rows = run('SELECT * FROM backup_objects WHERE vault = ? ORDER BY id DESC LIMIT 200', [$vault['id']])->fetchAll();
        json_out(['ok' => true, 'backups' => array_map('License\backup_public', $rows)]);
    } catch (\InvalidArgumentException $error) {
        backup_deny($error->getMessage(), (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Backup list failed: ' . get_class($error) . ' ' . $error->getMessage());
        backup_deny('服务暂不可用', 503);
    }
}

function backup_upload(): void {
    backup_cors();
    try {
        backup_gate();
        $vault = backup_vault();
        if (!backup_config()['enabled']) backup_deny('云端备份暂停上传，已经上传的照常可以取回', 503);
        $upload = backup_header('x-backup-upload');
        $index = backup_header('x-backup-part');
        if (!preg_match('/^[0-9a-f]{16}$/D', $upload) || !preg_match('/^\d{1,3}$/D', $index) || (int)$index >= BACKUP_PARTS_MAX) {
            backup_deny('请求格式错误', 400);
        }
        $length = (int)($_SERVER['CONTENT_LENGTH'] ?? 0);
        if ($length <= 0 || $length > BACKUP_PART_MAX) backup_deny('每一段的大小不对', 413);
        $raw = file_get_contents('php://input', false, null, 0, BACKUP_PART_MAX + 1);
        if (!is_string($raw) || strlen($raw) !== $length) backup_deny('这一段没有收全', 400);

        $dir = backup_tmp() . '/' . $upload;
        $meta = $dir . '/meta.json';
        if ($index === '0') {
            // 新的一次上传：同名目录是残留就清掉（编号是随机的，撞上了也只是让前一次作废）
            backup_remove_tree($dir);
            backup_ensure_dir($dir);
            file_put_contents($meta, json_encode(['vault' => $vault['dir'], 'at' => time()]), LOCK_EX);
        } else {
            $owner = is_file($meta) ? json_decode((string)file_get_contents($meta), true) : null;
            if (!is_array($owner) || ($owner['vault'] ?? '') !== $vault['dir']) backup_deny('这次上传已经过期，请重新备份', 410);
        }
        file_put_contents($dir . '/' . str_pad($index, 4, '0', STR_PAD_LEFT) . '.part', $raw, LOCK_EX);
        json_out(['ok' => true, 'received' => (int)$index]);
    } catch (\InvalidArgumentException $error) {
        backup_deny($error->getMessage(), (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Backup upload failed: ' . get_class($error) . ' ' . $error->getMessage());
        backup_deny('服务暂不可用', 503);
    }
}

function backup_commit(): void {
    backup_cors();
    try {
        $raw = relay_raw(BACKUP_JSON_MAX);
        /* 提交一份新的备份要套餐：绑定和提交这两个入口查，取回和删除不查 */
        $plan = backup_plan($raw);
        $vault = backup_vault();
        $config = backup_config();
        if (!$config['enabled']) backup_deny('云端备份暂停上传，已经上传的照常可以取回', 503);
        if ((int)$vault['card_id'] !== (int)$plan['card_id']) {
            /* 第一版建的保险箱没有卡号；换了卡续费也记成现在这张 */
            run('UPDATE backup_vaults SET card_id = ? WHERE id = ?', [(int)$plan['card_id'], $vault['id']]);
        }
        $body = relay_json($raw);
        $upload = backup_field($body, 'upload');
        $parts = backup_field($body, 'parts');
        $size = backup_field($body, 'size');
        $sha = strtolower(backup_field($body, 'sha256'));
        $fingerprint = strtolower(backup_field($body, 'fingerprint'));
        $name = backup_field($body, 'name');
        $device = backup_field($body, 'device');
        if (!preg_match('/^[0-9a-f]{16}$/D', $upload) || !preg_match('/^\d{1,3}$/D', $parts) || (int)$parts < 1 || (int)$parts > BACKUP_PARTS_MAX
            || !preg_match('/^\d{1,10}$/D', $size) || !preg_match('/^[0-9a-f]{64}$/D', $sha)) {
            backup_deny('请求格式错误', 400);
        }
        if (!preg_match('/^[0-9a-f]{64}$/D', $fingerprint)) $fingerprint = '';
        if (!preg_match('/^[A-Za-z0-9._-]{1,120}$/D', $name)) $name = 'shiguang-backup.sgbk';
        if (!preg_match('/^[A-Za-z0-9\x{4e00}-\x{9fa5}]{1,20}$/uD', $device)) $device = '';
        $size = (int)$size;
        $parts = (int)$parts;
        $now = time();

        $dir = backup_tmp() . '/' . $upload;
        $meta = is_file($dir . '/meta.json') ? json_decode((string)file_get_contents($dir . '/meta.json'), true) : null;
        if (!is_array($meta) || ($meta['vault'] ?? '') !== $vault['dir']) backup_deny('这次上传已经过期，请重新备份', 410);
        $files = [];
        $total = 0;
        for ($i = 0; $i < $parts; $i++) {
            $file = $dir . '/' . str_pad((string)$i, 4, '0', STR_PAD_LEFT) . '.part';
            if (!is_file($file)) backup_deny('还有分段没有传完，请重新备份', 400);
            $files[] = $file;
            $total += (int)filesize($file);
        }
        if ($total !== $size) {
            backup_remove_tree($dir);
            backup_deny('备份的长度对不上，请重新备份', 400);
        }

        $used = (int)run('SELECT COALESCE(SUM(size), 0) FROM backup_objects WHERE vault = ?', [$vault['id']])->fetchColumn();
        $all = (int)run('SELECT COALESCE(SUM(size), 0) FROM backup_objects')->fetchColumn();
        if ($size > $config['quotaMb'] * 1048576) backup_deny('这份备份超过了单个用户的云端空间', 413);
        if ($all + $size > $config['totalMb'] * 1048576) backup_deny('服务器的备份空间已经用完，请联系发行方', 507);

        // 内容和最新的一份一样：不重复存
        if ($fingerprint !== '') {
            $latest = run('SELECT * FROM backup_objects WHERE vault = ? ORDER BY id DESC LIMIT 1', [$vault['id']])->fetch();
            if ($latest !== false && (string)$latest['fingerprint'] === $fingerprint) {
                backup_remove_tree($dir);
                json_out(['ok' => true, 'skipped' => true, 'backup' => backup_public($latest)]);
            }
        }

        // 拼成一个文件：开头一行 PHP 的 exit，后面是密文；边拼边算校验值
        backup_ensure_dir(backup_root() . '/v');
        $target = backup_root() . '/v/' . $vault['dir'];
        backup_ensure_dir($target);
        $temp = $target . '/' . bin2hex(random_bytes(8)) . '.php.tmp';
        $out = @fopen($temp, 'wb');
        if ($out === false) throw new \RuntimeException('写不了备份文件');
        $ctx = hash_init('sha256');
        $written = strlen(BACKUP_FILE_GUARD) + $size;
        fwrite($out, BACKUP_FILE_GUARD);
        foreach ($files as $file) {
            $chunk = file_get_contents($file);
            if (!is_string($chunk)) {
                fclose($out);
                @unlink($temp);
                throw new \RuntimeException('读不了分段');
            }
            fwrite($out, $chunk);
            hash_update($ctx, $chunk);
        }
        $hash = hash_final($ctx);
        fclose($out);
        if (!hash_equals($sha, $hash) || (int)@filesize($temp) !== $written) {
            @unlink($temp);
            backup_remove_tree($dir);
            backup_deny('备份的校验值对不上，请重新备份', 400);
        }
        $relative = 'v/' . $vault['dir'] . '/' . gmdate('Ymd-His', $now) . '-' . bin2hex(random_bytes(4)) . '.php';
        if (!@rename($temp, backup_real_path($relative))) {
            @unlink($temp);
            throw new \RuntimeException('放不下备份文件');
        }
        @chmod(backup_real_path($relative), 0640);
        $id = immediate(db(), function () use ($vault, $name, $size, $sha, $fingerprint, $device, $now, $relative) {
            run('INSERT INTO backup_objects (vault, name, size, sha, fingerprint, device, created_at, path) VALUES (?, ?, ?, ?, ?, ?, ?, ?)',
                [$vault['id'], $name, $size, $sha, $fingerprint, $device, $now, $relative]);
            run('UPDATE backup_vaults SET uploads = uploads + 1, last_seen = ? WHERE id = ?', [$now, $vault['id']]);
            return (int)db()->lastInsertId();
        });
        backup_remove_tree($dir);
        backup_prune($vault['id'], $config);
        backup_sweep_tmp();
        $row = run('SELECT * FROM backup_objects WHERE id = ?', [$id])->fetch();
        json_out(['ok' => true, 'backup' => $row === false ? ['id' => (string)$id] : backup_public($row)]);
    } catch (\InvalidArgumentException $error) {
        backup_deny($error->getMessage(), (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Backup commit failed: ' . get_class($error) . ' ' . $error->getMessage());
        backup_deny('服务暂不可用', 503);
    }
}

function backup_download(): void {
    backup_cors();
    try {
        $body = backup_body();
        $vault = backup_vault();
        $id = filter_var($body['id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        if ($id === false) backup_deny('请求格式错误', 400);
        $row = run('SELECT * FROM backup_objects WHERE id = ? AND vault = ?', [$id, $vault['id']])->fetch();
        if ($row === false) backup_deny('这份备份已经不在了', 404);
        $path = backup_real_path((string)$row['path']);
        if (!is_file($path)) {
            error_log('Backup file missing: ' . (string)$row['path']);
            backup_deny('这份备份的文件不见了', 410);
        }
        $fp = @fopen($path, 'rb');
        if ($fp === false) backup_deny('这份备份暂时读不出来', 503);
        fseek($fp, strlen(BACKUP_FILE_GUARD));
        header('Content-Type: application/octet-stream');
        header('Content-Length: ' . (int)$row['size']);
        header('X-Backup-Sha256: ' . (string)$row['sha']);
        header('Content-Disposition: attachment; filename="' . (string)$row['name'] . '"');
        header('Cache-Control: no-store');
        header('X-Accel-Buffering: no');
        fpassthru($fp);
        exit;
    } catch (\InvalidArgumentException $error) {
        backup_deny($error->getMessage(), (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Backup download failed: ' . get_class($error) . ' ' . $error->getMessage());
        backup_deny('服务暂不可用', 503);
    }
}

function backup_delete(): void {
    backup_cors();
    try {
        $body = backup_body();
        $vault = backup_vault();
        if (($body['all'] ?? null) === true) {
            $rows = run('SELECT id, path FROM backup_objects WHERE vault = ?', [$vault['id']])->fetchAll();
            immediate(db(), function () use ($vault) {
                run('DELETE FROM backup_objects WHERE vault = ?', [$vault['id']]);
            });
            foreach ($rows as $row) @unlink(backup_real_path((string)$row['path']));
            json_out(['ok' => true, 'deleted' => count($rows)]);
        }
        $id = filter_var($body['id'] ?? null, FILTER_VALIDATE_INT, ['options' => ['min_range' => 1]]);
        if ($id === false) backup_deny('请求格式错误', 400);
        $row = run('SELECT * FROM backup_objects WHERE id = ? AND vault = ?', [$id, $vault['id']])->fetch();
        if ($row === false) backup_deny('这份备份已经不在了', 404);
        immediate(db(), function () use ($id) {
            run('DELETE FROM backup_objects WHERE id = ?', [$id]);
        });
        @unlink(backup_real_path((string)$row['path']));
        json_out(['ok' => true]);
    } catch (\InvalidArgumentException $error) {
        backup_deny($error->getMessage(), (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Backup delete failed: ' . get_class($error) . ' ' . $error->getMessage());
        backup_deny('服务暂不可用', 503);
    }
}

/* ----------------------------------------------------------------------------------------------- */
/* 后台                                                                                              */

/** 这是不是后台里“云端备份”那一页的请求（relay-api.php 据此分流） */
function backup_admin_request(): bool {
    $view = text($_GET['view'] ?? null);
    $action = text($_POST['action'] ?? null);
    return strpos($view, 'backup') === 0 || strpos($action, 'backup_') === 0;
}

function backup_admin_state(): array {
    backup_migrate();
    $config = backup_config();
    $totals = db()->query('SELECT
        (SELECT COUNT(*) FROM backup_vaults) AS vaults,
        (SELECT COUNT(*) FROM backup_vaults WHERE uploads > 0) AS used,
        (SELECT COUNT(*) FROM backup_objects) AS objects,
        (SELECT COALESCE(SUM(size), 0) FROM backup_objects) AS bytes')->fetch();
    $recent = run('SELECT id, vault, name, size, device, created_at FROM backup_objects ORDER BY id DESC LIMIT 100')->fetchAll();
    foreach ($recent as &$row) $row['vault'] = substr((string)$row['vault'], 0, 8) . '…';
    unset($row);
    $vaults = run('SELECT v.dir, v.created_at, v.last_seen, v.uploads, COUNT(o.id) AS backups, COALESCE(SUM(o.size), 0) AS bytes
        FROM backup_vaults v LEFT JOIN backup_objects o ON o.vault = v.id
        GROUP BY v.dir ORDER BY bytes DESC, v.last_seen DESC LIMIT 50')->fetchAll();
    return [
        'config' => $config,
        'defaults' => ['keep' => 10, 'quotaMb' => 200, 'totalMb' => 2048],
        'totals' => [
            'vaults' => (int)$totals['vaults'], 'used' => (int)$totals['used'], 'objects' => (int)$totals['objects'],
            'bytes' => (int)$totals['bytes'], 'limitBytes' => $config['totalMb'] * 1048576, 'tmpBytes' => backup_dir_bytes(backup_tmp()),
        ],
        'recent' => $recent,
        'vaults' => $vaults,
    ];
}

function backup_admin_settings(): void {
    $keep = text($_POST['keep'] ?? null);
    $quota = text($_POST['quotaMb'] ?? null);
    $total = text($_POST['totalMb'] ?? null);
    $enabled = text($_POST['enabled'] ?? '') === '1' ? '1' : '0';
    if (!ctype_digit($keep) || (int)$keep < 1 || (int)$keep > 200) throw new \InvalidArgumentException('保留份数需为 1 到 200 的整数');
    if (!ctype_digit($quota) || (int)$quota < 10 || (int)$quota > 20480) throw new \InvalidArgumentException('单用户空间需为 10 到 20480 MB');
    if (!ctype_digit($total) || (int)$total < 100 || (int)$total > 204800) throw new \InvalidArgumentException('全站空间需为 100 到 204800 MB');
    if ((int)$quota > (int)$total) throw new \InvalidArgumentException('单用户空间不能大于全站空间');
    immediate(db(), function () use ($keep, $quota, $total, $enabled) {
        setting_set('backup_keep', (string)(int)$keep);
        setting_set('backup_quota_mb', (string)(int)$quota);
        setting_set('backup_total_mb', (string)(int)$total);
        setting_set('backup_enabled', $enabled);
    });
    audit('admin', '', '通过', '保存云端备份设置：保留 ' . (int)$keep . ' 份，单用户 ' . (int)$quota . ' MB，全站 ' . (int)$total . ' MB' . ($enabled === '1' ? '' : '，暂停上传'));
}

function backup_admin_objects(string $raw, int $most = 200): array {
    $ids = [];
    foreach (explode(',', $raw) as $piece) {
        $id = (int)trim($piece);
        if ($id > 0) $ids[$id] = $id;
    }
    if (!$ids) throw new \InvalidArgumentException('请先勾选备份');
    if (count($ids) > $most) throw new \InvalidArgumentException('一次最多操作 ' . $most . ' 个');
    return array_values($ids);
}

function backup_admin_delete(): array {
    $ids = backup_admin_objects(text($_POST['ids'] ?? null));
    $rows = immediate(db(), function () use ($ids) {
        $found = run('SELECT id, path FROM backup_objects WHERE id IN (' . implode(', ', array_fill(0, count($ids), '?')) . ')', $ids)->fetchAll();
        run('DELETE FROM backup_objects WHERE id IN (' . implode(', ', array_fill(0, count($ids), '?')) . ')', $ids);
        return $found;
    });
    foreach ($rows as $row) @unlink(backup_real_path((string)$row['path']));
    audit('admin', '', '通过', '删除云端备份 ' . count($rows) . ' 份');
    return ['deleted' => count($rows)];
}

function backup_admin_vault_delete(): array {
    $dir = text($_POST['dir'] ?? null);
    if (!preg_match('/^[0-9a-f]{32}$/D', $dir)) throw new \InvalidArgumentException('用户标识无效');
    $vault = run('SELECT id FROM backup_vaults WHERE dir = ?', [$dir])->fetch();
    if ($vault === false) throw new \InvalidArgumentException('这个用户不存在');
    $rows = immediate(db(), function () use ($vault) {
        $found = run('SELECT id, path FROM backup_objects WHERE vault = ?', [$vault['id']])->fetchAll();
        run('DELETE FROM backup_objects WHERE vault = ?', [$vault['id']]);
        return $found;
    });
    foreach ($rows as $row) @unlink(backup_real_path((string)$row['path']));
    audit('admin', '', '通过', '删除一个用户的全部云端备份：' . count($rows) . ' 份');
    return ['deleted' => count($rows)];
}

/** 按现在的保留份数和空间把所有用户过一遍，再清掉没人要的临时分段 */
function backup_admin_sweep(): array {
    $config = backup_config();
    $removed = 0;
    foreach (run('SELECT id FROM backup_vaults')->fetchAll() as $vault) $removed += backup_prune((string)$vault['id'], $config);
    $before = backup_dir_bytes(backup_tmp());
    $root = backup_tmp();
    foreach (scandir($root ?: '.') ?: [] as $name) {
        $dir = $root . '/' . $name;
        if ($name[0] === '.' || !is_dir($dir)) continue;
        backup_remove_tree($dir);
    }
    audit('admin', '', '通过', '清理云端备份：让出 ' . $removed . ' 份，临时文件 ' . $before . ' 字节');
    return ['removed' => $removed, 'tmpBytes' => $before];
}

function backup_admin(): void {
    admin_gate(true);
    try {
        if ($_SERVER['REQUEST_METHOD'] === 'GET') {
            admin_require();
            json_out(['ok' => true, 'data' => backup_admin_state()]);
        }
        if ($_SERVER['REQUEST_METHOD'] !== 'POST') json_out(['ok' => false, 'message' => '方法不允许'], 405);
        admin_csrf();
        admin_require();
        backup_migrate();
        $action = text($_POST['action'] ?? null);
        $extra = [];
        if ($action === 'backup_settings') backup_admin_settings();
        elseif ($action === 'backup_delete') $extra = backup_admin_delete();
        elseif ($action === 'backup_vault_delete') $extra = backup_admin_vault_delete();
        elseif ($action === 'backup_sweep') $extra = backup_admin_sweep();
        else throw new \InvalidArgumentException('操作不存在');
        json_out(['ok' => true] + $extra);
    } catch (\InvalidArgumentException $error) {
        json_out(['ok' => false, 'message' => $error->getMessage()], (int)$error->getCode() ?: 400);
    } catch (\Throwable $error) {
        error_log('Backup admin failed: ' . get_class($error) . ' ' . $error->getMessage());
        json_out(['ok' => false, 'message' => '保存或查询失败，请检查服务端存储'], 503);
    }
}

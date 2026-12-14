// 本地规则路由要用的口语解析：金额、日期、时间段、记账分类。
// 接了真实模型时用不上这些——模型自己理解句子，再调用工具。

import { addDays, fmtDateCN, mentionedDay, normalizeDateInput, parseDateKey, toDateKey, weekdayLabel } from "../../shared/dates";
import type { TransactionType } from "../../shared/schemas";

const CN_DIGITS: Record<string, number> = { 零: 0, 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };
const CN_UNITS: Record<string, number> = { 十: 10, 百: 100, 千: 1000, 万: 10000 };

/** "35""三十五""一百二"（口语里是 120）"两千五"（2500）"三点五" → 数字；认不出返回 null */
export function readNumber(word: string): number | null {
  if (/^\d+(?:\.\d+)?$/.test(word)) return Number(word);
  const [whole, ...rest] = word.split("点");
  let total = 0;
  let section = 0;
  let digit = 0;
  let seen = false;
  let lastUnit = 0;
  // 上一个单位后面跟着"零"："一百零二"是 102，不是 120
  let zeroAfterUnit = false;
  for (const ch of whole) {
    if (ch in CN_DIGITS) {
      if (ch === "零") zeroAfterUnit = true;
      else digit = CN_DIGITS[ch];
      seen = true;
      continue;
    }
    const unit = CN_UNITS[ch];
    if (unit === undefined) return null;
    // 开头的"十"是一十："十五""十万"
    if (!seen) digit = 1;
    if (unit === 10000) {
      total = (total + section + digit) * unit;
      section = 0;
      lastUnit = 0;
    } else {
      section += digit * unit;
      lastUnit = unit;
    }
    digit = 0;
    seen = true;
    zeroAfterUnit = false;
  }
  if (!seen && digit === 0) return null;
  // 末尾单独一个数字："一百二"是 120，"两千五"是 2500，"一万二"是 12000
  if (digit > 0) {
    if (!zeroAfterUnit && lastUnit >= 100) section += digit * (lastUnit / 10);
    else if (!zeroAfterUnit && lastUnit === 0 && total > 0) section += digit * 1000;
    else section += digit;
  }
  let value = total + section;
  if (rest.length) {
    const fraction = [...rest[0]]
      .map((ch) => CN_DIGITS[ch] ?? (/^\d$/.test(ch) ? Number(ch) : Number.NaN))
      .join("");
    if (fraction && !fraction.includes("NaN")) value = Number(`${value}.${fraction}`);
  }
  return value;
}

// ───────────── 金额 ─────────────

export interface MoneyHit {
  value: number;
  index: number;
  length: number;
  text: string;
}

const NUM = "(?:\\d+(?:\\.\\d{1,2})?|[零一二两三四五六七八九十百千万]+(?:点[零一二三四五六七八九\\d]+)?)";
const NOT_WORD = "(?![\\u4e00-\\u9fa5])";

// 35元 / 35块钱 / 三十五块 / 三块五 / 五毛 / 1万2 / ¥35
const MONEY_RE = new RegExp(
  [
    `[¥￥]\\s*(?<sym>${NUM})`,
    `(?<yuan>${NUM})\\s*(?:元|块钱)`,
    `(?<kuai>${NUM})\\s*块\\s*(?<tail>${NUM})?${NOT_WORD}`,
    `(?<jiao>${NUM})\\s*(?:毛|角)${NOT_WORD}`,
    `(?<wan>${NUM})\\s*万\\s*(?<wanTail>${NUM})?`,
  ].join("|"),
  "g",
);

// "午饭 35"这种不带单位的数字，只有整句明显在记账时才当成金额
const BARE_RE = new RegExp(
  `(?<![\\d.:：\\-—~～/])(?<amount>\\d+(?:\\.\\d{1,2})?)(?![\\d.,%])(?!\\s*(?:点|分|小时|分钟|公里|千米|km|页|个|次|件|本|杯|份|块|元|号|月|日|周|星期|天|折|%|米|卡|千卡|cal|kg|公斤|斤|两|岁|楼|层|路|条|道|遍|套|组|轮|局|场|集|章|节|课|度|秒|年|倍|成|人|位|名|张|只|瓶|盒|袋|双|支|台|部|辆|间|家|处|步|百|千|万))`,
  "gi",
);

const CN_FRACTION_DIGITS: Record<string, number> = { 一: 1, 二: 2, 两: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9, 零: 0 };

/** "三块五"里的"五"是 5 角，"三块二五"是 0.25 元 */
function jiaoTail(tail: string | undefined): number {
  if (tail === undefined) return 0;
  const chars = [...tail];
  const digits = chars.map((ch) => (/^\d$/.test(ch) ? Number(ch) : CN_FRACTION_DIGITS[ch])).filter((d): d is number => d !== undefined);
  if (digits.length !== chars.length || !digits.length) return 0;
  return Number(`0.${digits.join("")}`);
}

/** "1万2"是 12000，"1万25"是 12500，"1万2千"是 12000 */
function wanTail(tail: string | undefined): number {
  const n = tail === undefined ? null : readNumber(tail);
  if (n === null || n <= 0) return 0;
  return n < 10 ? n * 1000 : n < 100 ? n * 100 : n;
}

/** 句子里出现的金额，按位置排好 */
export function findMoney(text: string, allowBare: boolean): MoneyHit[] {
  const hits: MoneyHit[] = [];
  const taken: Array<[number, number]> = [];
  for (const m of text.matchAll(MONEY_RE)) {
    const g = m.groups ?? {};
    const value =
      g.sym !== undefined
        ? readNumber(g.sym)
        : g.yuan !== undefined
          ? readNumber(g.yuan)
          : g.kuai !== undefined
            ? (readNumber(g.kuai) ?? 0) + jiaoTail(g.tail)
            : g.jiao !== undefined
              ? (readNumber(g.jiao) ?? 0) / 10
              : g.wan !== undefined
                ? (readNumber(g.wan) ?? 0) * 10000 + wanTail(g.wanTail)
                : null;
    if (value === null || !(value > 0)) continue;
    const index = m.index ?? 0;
    hits.push({ value: Math.round(value * 100) / 100, index, length: m[0].length, text: m[0] });
    taken.push([index, index + m[0].length]);
  }
  if (allowBare) {
    for (const m of text.matchAll(BARE_RE)) {
      const index = (m.index ?? 0) + (m[0].length - m[1].length);
      const end = index + m[1].length;
      // 和前面认出的金额重叠的跳过，比如"1万2"里的 1
      if (taken.some(([s, e]) => index < e && end > s)) continue;
      const value = Number(m[1]);
      if (!(value >= 0.5) || value > 1_000_000) continue;
      hits.push({ value, index, length: m[1].length, text: m[1] });
    }
  }
  return hits.sort((a, b) => a.index - b.index);
}

// ───────────── 记账 ─────────────

/** 整句里出现这些词，说明用户是在记账 */
const LEDGER_CUE_RE = /记一?笔|记一下|记下|记账|花了?|花掉|付了?|支付了?|消费|支出|收入|进账|到账|工资|奖金|红包|兼职|报销|退款|收到了?|赚了|转账|买了?/;
/** 没有上面那些词时，靠动词判断："打车 32""订机票 850 元" */
const LEDGER_ACTION_RE = /买|付|充|缴|交|吃|喝|打车|订|外卖|发[了出个]|领[了取]|收[到入了]|赚|刷|房租|话费|油费|停车/;
const INCOME_RE = /收入|进账|到账|工资|奖金|兼职|理财|收益|利息|分红|报销|退款|退货|收到了?|收了|赚了|外快|稿费|私活|压岁/;
const RED_PACKET_OUT_RE = /发[了出个]?红包|送红包|红包[给发]|随礼|份子/;
const ACCOUNT_RE: Array<[RegExp, string]> = [
  [/微信/, "微信"],
  [/支付宝/, "支付宝"],
  [/信用卡|刷卡|银行卡/, "银行卡"],
  [/现金/, "现金"],
];

export interface ParsedTransaction {
  type: TransactionType;
  amount: number;
  category: string;
  account: string;
  note: string;
  date: string;
}

// 同一个位置同时命中几类时，排在前的优先：所以"吃药"归医疗，不归餐饮
const EXPENSE_RULES: Array<[string, string]> = [
  ["医疗", "药|医院|挂号|看病|诊所|体检|门诊|牙医|牙科|眼镜|维生素|保健品|创可贴|口罩|疫苗|理疗|检查费"],
  ["通讯", "话费|流量|电话费|宽带|网费|手机费|充话费"],
  ["居家", "房租|水电|燃气|煤气|物业|取暖|家具|家电|维修|保洁|收纳|日用|纸巾|洗衣液|洗衣粉|牙膏|洗发|沐浴|垃圾袋|灯具|插座|电池"],
  ["人情", "红包|礼物|份子|随礼|请客|送礼|喜糖|贺礼|压岁|孝敬"],
  ["教育", "书|课程|课|学费|培训|考试|报名|网课|教材|文具|笔记本|钢琴|吉他|补习|辅导|知识付费|打印|讲座"],
  ["运动", "健身|球场|场地|游泳馆|瑜伽|私教|教练|球拍|跑鞋|运动|滑雪|攀岩|蹦床|泳衣|运动裤|骑行"],
  ["旅行", "酒店|民宿|旅馆|住宿|旅行|旅游|跟团|签证|景区|行李|门票|车票|机票|火车票"],
  ["娱乐", "电影|ktv|游戏|会员|视频|演出|剧本杀|密室|唱歌|酒吧|网吧|steam|switch|皮肤|充值|景点|游乐|彩票|音乐|桌游|直播|打赏|网易云|爱奇艺|腾讯视频|优酷|哔哩|雀魂|奶茶|甜品|蛋糕|零食"],
  ["交通", "打车|的士|出租车|滴滴|地铁|公交|巴士|高铁|火车|动车|机票|航班|停车|加油|油费|过路|高速|etc|单车|车费|船票|交通|代驾|洗车|保养|修车|违章|地铁票"],
  ["购物", "买|购|淘宝|京东|拼多多|天猫|超市|便利店|商场|网购|下单|订单|快递|衣服|裤子|鞋|包|化妆品|护肤品|数码|手机壳|电脑|耳机|充电器|数据线|玩具|饰品|五金"],
  ["餐饮", "早饭|早餐|午饭|午餐|晚饭|晚餐|夜宵|宵夜|外卖|火锅|烧烤|吃饭|吃|喝|菜|面|米粉|粉|饮料|可乐|面包|汉堡|炸鸡|食堂|餐厅|饭店|小吃|咖啡|茶|水果|肉"],
];

const INCOME_RULES: Array<[string, string]> = [
  ["工资", "工资|薪水|薪资|月薪|底薪|年终|工资条"],
  ["奖金", "奖|奖金|提成|绩效|津贴|补贴"],
  ["红包", "红包|压岁"],
  ["兼职", "兼职|外快|私活|接单|稿费|稿酬|跑腿|代驾"],
  ["理财", "理财|基金|股票|利息|收益|分红|债|股"],
  ["退款", "退款|退货|退钱|退费"],
];

/** 最早出现的分类词决定分类；都没有就是"其他" */
export function detectCategory(type: TransactionType, text: string): string {
  const rules = type === "income" ? INCOME_RULES : EXPENSE_RULES;
  let best: string | null = null;
  let bestIndex = Infinity;
  for (const [category, words] of rules) {
    const m = text.match(new RegExp(words, "i"));
    if (m && m.index !== undefined && m.index < bestIndex) {
      best = category;
      bestIndex = m.index;
    }
  }
  return best ?? "其他";
}

export { mentionedDay };

const NOTE_PREFIX_RE =
  /^(?:帮我|给我|麻烦|记一?笔|记下|记一下|记账|今天|明天|昨天|前天|大前天|\d{1,2}\s*月\s*\d{1,2}\s*[日号]?|[\d一二两三四五六七八九十]+(?:点|点半)?(?:分)?|早上|早晨|上午|中午|下午|傍晚|晚上|凌晨|花了?|花掉|付了?|支付了?|消费了?|支出了?|买了?|订了?|点了个?|收了|收到了|发工资|进账|到账|收入|工资|共|一共|合计|总共|用微信|用支付宝|微信付|支付宝付|刷卡|另外|还有|然后|，|,|\s)+/;

/** 去掉金额、日期和"记一笔"这类口头引导，留下能当备注的短语 */
function cleanNote(clause: string, money: MoneyHit[]): string {
  let s = clause;
  for (const hit of [...money].sort((a, b) => b.index - a.index)) s = s.slice(0, hit.index) + " " + s.slice(hit.index + hit.length);
  s = s
    .replace(/[¥￥]|块钱|元|块钱|毛|角/g, " ")
    .replace(/[，。,.；;！!？?、]/g, " ");
  for (let i = 0; i < 4; i += 1) {
    const next = s.trimStart().replace(NOTE_PREFIX_RE, "");
    if (next === s.trimStart()) break;
    s = next;
  }
  return s
    .replace(/\s+/g, " ")
    .replace(/[的了啊吧呢]+$/g, "")
    .trim()
    .slice(0, 30);
}

/** 一句里写了"一共 50"时，以它为准，而不是前面分开的几笔 */
function pickAmount(clause: string, money: MoneyHit[]): number {
  const total = clause.match(new RegExp(`(?:一共|总共|合计|共计|共)\\s*(?:是|花了?)?\\s*(${NUM})`));
  if (total) {
    const value = readNumber(total[1]);
    if (value !== null && value > 0) return value;
  }
  return money[0].value;
}

/**
 * 一句话末尾单独一个汉字数："记一笔咖啡十五"的"十五"。
 * 说话时常常不带单位，听写认出来的数字又都是汉字，所以这种也算金额；
 * 但只在整句明显是在记账时才算（见 parseTransactions），前面是"周三""三月"的不算，
 * 像念位数那样的（"一二三四五"）也不算。
 */
const SPOKEN_NUM = "(?:[零一二两三四五六七八九十百千万]*[十百千万][零一二两三四五六七八九十百千万]*|[零一二两三四五六七八九])";
const SPOKEN_AMOUNT_RE = new RegExp(`(?<!星期)(?<!周)(?<!礼)(?<!月)(?<!号)(?<![零一二两三四五六七八九十百千万.\\d])(${SPOKEN_NUM}(?:点[零一二三四五六七八九]+)?)\\s*$`);
/** 整句只有"记一笔""帮我记一下"这类开头，后面才是账目 */
const CUE_ONLY_RE = /^(?:帮我|给我|麻烦|那个|然后)?(?:记一?笔|记一下|记下|记个?账)$/;

/**
 * 把一句话理解成若干笔账。不是在记账就返回 null。
 * "记一笔午饭 32，地铁 4 块" → 两笔支出；"跑步 5 公里" → null。
 */
export function parseTransactions(text: string, today: string): { items: ParsedTransaction[]; ignored: number } | null {
  // "咖啡 15""打车 32 块"这种没说做什么的短句，只要有个数、又没带别的单位，就明显是在记账
  const shortEntry = text.length <= 16 && /\d/.test(text) && !/(点|小时|分钟|公里|千米|km|上午|下午|晚上|早上|明天|后天|预算|大约|左右|值|杯|个|次|遍|页|本|份|条|道|套|组|张|只|瓶|盒|袋|斤|米|楼|层)/.test(text);
  const cued = LEDGER_CUE_RE.test(text) || shortEntry;
  const clauses = text.split(/[，,；;。\n！!？?]/).map((s) => s.trim()).filter(Boolean);
  const items: ParsedTransaction[] = [];
  let ignored = 0;
  let matched = false;
  for (const clause of clauses) {
    // 只是开了个头的一句（"记一笔""帮我记一下"）不算漏了金额：说话时常常在这里停一下
    if (CUE_ONLY_RE.test(clause)) continue;
    let money = findMoney(clause, cued);
    if (!money.length) {
      // 说了金额却不带单位："记一笔咖啡十五""午饭二十"
      const spoken = cued ? clause.match(SPOKEN_AMOUNT_RE) : null;
      const value = spoken ? readNumber(spoken[1]) : null;
      if (spoken && value !== null && value >= 0.5 && value <= 1_000_000) {
        const index = clause.length - spoken[0].length;
        money = [{ value, index, length: spoken[0].length, text: spoken[0] }];
      } else {
        if (clause) ignored += 1;
        continue;
      }
    }
    // 有金额却看不出是在记账，多半是别的话里碰巧带了数字（"预算 500 元的方案"）
    if (!cued && !LEDGER_ACTION_RE.test(clause)) return null;
    matched = true;
    const type: TransactionType = INCOME_RE.test(clause) && !RED_PACKET_OUT_RE.test(clause) ? "income" : "expense";
    const accountRule = ACCOUNT_RE.find(([re]) => re.test(clause));
    const category = detectCategory(type, clause);
    items.push({
      type,
      amount: pickAmount(clause, money),
      category,
      account: accountRule ? accountRule[1] : "",
      note: cleanNote(clause, money) || category,
      date: mentionedDay(clause, today) ?? mentionedDay(text, today) ?? today,
    });
  }
  return matched ? { items, ignored } : null;
}

// ───────────── 查账的时间范围 ─────────────

export interface DateRange {
  from: string;
  to: string;
  label: string;
}

function monthRange(anchor: string, monthOffset: number): { start: string; end: string; label: string } {
  const d = parseDateKey(anchor);
  const first = new Date(d.getFullYear(), d.getMonth() + monthOffset, 1);
  const last = new Date(d.getFullYear(), d.getMonth() + monthOffset + 1, 0);
  return { start: toDateKey(first), end: toDateKey(last), label: `${first.getFullYear()} 年 ${first.getMonth() + 1} 月` };
}

function singleDay(date: string, today: string): DateRange {
  const label = date === today ? "今天" : `${fmtDateCN(date)}（${weekdayLabel(date)}）`;
  return { from: date, to: date, label };
}

/** "这个月""上个月""最近 7 天""11 月""昨天"……默认这个月 */
export function detectRange(text: string, today: string): DateRange {
  let m: RegExpMatchArray | null;

  if (/上个?月/.test(text)) {
    const r = monthRange(today, -1);
    return { from: r.start, to: r.end, label: `上个月（${r.label}）` };
  }
  if (/今年/.test(text)) return { from: `${today.slice(0, 4)}-01-01`, to: today, label: "今年到现在" };
  if (/去年/.test(text)) {
    const year = Number(today.slice(0, 4)) - 1;
    return { from: `${year}-01-01`, to: `${year}-12-31`, label: `${year} 年` };
  }
  if ((m = text.match(/(\d{1,2})\s*月\s*(\d{1,2})\s*[日号]/))) {
    const date = normalizeDateInput(m[0], today);
    return singleDay(date, today);
  }
  if ((m = text.match(/(\d{1,2})\s*月(?!\s*\d)/))) {
    const currentMonth = parseDateKey(today).getMonth() + 1;
    const wanted = Number(m[1]);
    // 说了还没到的月份，多半是指去年那个月
    const anchor = wanted > currentMonth ? addDays(today, -365) : today;
    const r = monthRange(anchor, wanted - parseDateKey(anchor).getMonth() - 1);
    const end = r.end > today ? today : r.end;
    return { from: r.start, to: end, label: r.label };
  }
  const daysWord = text.match(/(?:最近|近|过去|前|这)\s*(\d+|[一二两三四五六七八九十]+)\s*天/) ?? text.match(/(\d+|[一二两三四五六七八九十]+)\s*天(?:来|内|里|以内)/);
  if (daysWord) {
    const days = Math.min(366, Math.max(1, readNumber(daysWord[1]) ?? 7));
    return { from: addDays(today, -(days - 1)), to: today, label: `最近 ${days} 天` };
  }
  if (/这?一?周|本周|这个星期/.test(text)) {
    const monday = addDays(today, -((parseDateKey(today).getDay() + 6) % 7));
    const label = monday === today ? "今天" : `本周（${fmtDateCN(monday)}至今）`;
    return { from: monday, to: today, label };
  }
  if (/大?前天/.test(text)) return singleDay(addDays(today, /大前天/.test(text) ? -3 : -2), today);
  if (/昨[天晚]/.test(text)) return singleDay(addDays(today, -1), today);
  if (/今天|今日/.test(text)) return singleDay(today, today);

  const r = monthRange(today, 0);
  return { from: r.start, to: today, label: `${parseDateKey(today).getMonth() + 1} 月 1 日到现在` };
}

// ───────────── 找记录 ─────────────

/** 这句话是让助手翻过去的记录：“找一下看牙的记录”“上次去看牙是什么时候”“我有没有记过牙医”“查一下跑步” */
const SEARCH_CUE_RE =
  /(?:找找|找|搜|翻|寻)(?:一|些)?(?:下|一下|出|到|过)|搜索|搜搜|查找|翻查|翻翻|查(?:一|些)?(?:下|一下)|[上里的]记录|(?:上次|上一次|最近一次|哪次|哪一次)[^，。]{0,16}(?:什么时候|哪天|哪一天|是几号|几号)|(?:有没有|是不是|是否|记没记)[^，。]{0,12}(?:过|记过|写过|记下)/;
/** 明显是在安排事情时不算找记录：“帮我安排一下，先查一下资料再写周报” */
const ARRANGE_RE = /排一?下|排进|排满|安排|规划|提醒我|待办/;

export function isSearchQuery(text: string): boolean {
  return !ARRANGE_RE.test(text) && SEARCH_CUE_RE.test(text);
}

/** “帮我找一下”“上次”“是什么时候”这类说法，找的时候去掉 */
const SEARCH_FILLER_RE =
  /帮我|给我|麻烦你?|请你?|我想知道|想知道|我想|我要|能不能|可不可以|能否|可以帮我|(?:找找|找|搜|翻|寻)(?:一|些)?(?:下|一下|出|到|过)?|搜索|搜搜|查找|翻查|翻翻|查(?:一|些)?(?:下|一下)?|有关|相关|关于|和|的?记录|记录|有没有|是不是|是否|记没记|记过|写过|记下|过|上次|上一次|最近一次|哪次|哪一次|什么时候|哪一天|哪天|是几号|几号|是什么|时候|我的|我|里面|当中|的|了|呢|吗|吧|啊|呀|哈|是|在|去/g;

/** 从这句话里取出要找的那件事：“上次去看牙是什么时候”→“看牙”。取不出时返回空字符串 */
export function searchKeyword(text: string): string {
  let rest = text;
  for (let round = 0; round < 4; round += 1) {
    const next = rest.replace(SEARCH_FILLER_RE, " ");
    if (next === rest) break;
    rest = next;
  }
  return rest
    .replace(/(?:^|\s)(?:的)?事[儿]?(?=\s|$)/g, " ")
    .replace(/[\s，。,.；;！!？?、]+/g, " ")
    .trim()
    .slice(0, 30);
}

// ───────────── 目标 ─────────────

/** 要把一个目标拆成几步的说法：“帮我拆成步骤”“分成四个阶段”“这个目标怎么拆” */
export function isGoalPlanQuery(text: string): boolean {
  // “先别拆”“不用拆”是在说不要拆
  if (/^(?:我们|我|还是|先)?(?:不|别|不用|不必)(?:要)?拆/.test(text)) return false;
  if (/分成?[几数多两二三四五六七八九十\d]+\s*个?(?:步|阶段|部分)|分步骤|分阶段|里程碑/.test(text)) return true;
  // 光一个“拆”字可能是“拆装”“拆机”：得是“拆成”“拆一下”“帮我拆”“拆五步”这类说法才算
  if (/拆(?:成|解|分|作|为|一下)|(?:帮我|请|把|将|能不能|可以)[^，。]{0,8}拆|拆[^，。]{0,6}(?:步|阶段|里程碑)/.test(text)) return true;
  // “塑料怎么分解”是在问问题，得有请人帮忙的意思才算
  return /分解/.test(text) && /帮我|请|能不能|可以|给我|一下/.test(text);
}

/** 问目标做到了哪一步，或者自己有哪些目标 */
export function isGoalProgressQuery(text: string): boolean {
  return /目标[^，。]{0,10}(?:进展|进度|做到哪|做到了哪|完成了?多少|完成(?:了)?吗|达成了?吗|怎么样|如何|还剩|到哪一步)|(?:我有|都有)(?:什么|哪些|啥)目标|目标(?:实现|达成|完成)得/.test(text);
}

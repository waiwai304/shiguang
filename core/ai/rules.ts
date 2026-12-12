// 演示引擎识别通知文字时使用的规则。
import { readNumber } from "../agent/parse";

/** 明显不是"要做的事"的通知：验证码、营销、系统提示等 */
export const NOTIFICATION_IGNORE_RE =
  /验证码|校验码|动态码|激活码|优惠|折扣|红包|优惠券|限时|秒杀|清仓|满减|点赞了|评论了|关注了|转发了|新闻|热点|排行|更新提示|新版本|存储空间|电量|登录|安全提醒/;

/** 像是事项的通知：会议、约见、截止、出行、预约等 */
export const NOTIFICATION_EVENT_RE =
  /会议|开会|例会|周会|月会|评审|约了|约在|约好|面谈|面试|上课|开课|课程|考试|测验|答辩|取件|取快递|驿站|缴费|截止|提交|报送|出发|登机|航班|高铁|火车|动车|大巴|电影|演出|演唱会|话剧|预约|挂号|复诊|体检|生日|聚餐|饭局|聚会|团建|培训|讲座|活动|报到|值班|排班|签约|签合同|家长会|开题|交房|收房|比赛|报名|陪诊|见面|碰头|集合|相约|一起(?:吃|去|跑|打|玩|学|练|逛)|[\u4e00-\u9fa5]{1,6}(?:馆|门口|楼下|校门|公司|店|操场|教室|机场|车站|大厅)见|论文|初稿|作业|材料|回执|签收|确认单|调休|晨会|站会|述职|接机|送机|接站|放学|返程|入住|退房|搬家|取货|寄件|还款|交租|续保|年检|洗牙|复查|疫苗|笔试|彩排|私教课/;

/** 聊天里也常说的词：要配合具体的钟点才算一件事。“八点半上班”是日程，“今天上班好累”不是 */
export const NOTIFICATION_TIMED_EVENT_RE = /上班|打卡|到岗|签到|交班|接人|约会/;

const CN = "[零〇一二两三四五六七八九十]";

const CN_CLOCK_RE = new RegExp(`(${CN}{1,3})\\s*[点时]\\s*(半|[一二三]刻|${CN}{1,3}\\s*分?|${CN}{1,3})?`, "g");

/**
 * 把“八点半”“十点二十”“三点一刻”写成“8点30分”“10点20分”“3点15分”：后面的规则只认阿拉伯数字。
 * “差一点”“早一点”不是钟点，原样留着。
 */
export function normalizeClock(text: string): string {
  return text.replace(CN_CLOCK_RE, (whole: string, hourWord: string, tail: string | undefined) => {
    const hour = readNumber(hourWord);
    if (hour === null || hour > 24 || (tail === undefined && hourWord === "一")) return whole;
    let minute = 0;
    if (tail === "半") minute = 30;
    else if (tail && /[一二三]刻/.test(tail)) minute = 15 * (readNumber(tail[0]) ?? 1);
    else if (tail) {
      const value = readNumber(tail.replace("分", "").trim());
      if (value === null || value > 59) return whole;
      minute = value;
    }
    return `${hour}点${minute}分`;
  });
}

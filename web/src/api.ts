// 界面和本地数据层之间的唯一入口。数据全部存在这台设备自己的本地存储里，没有服务器。
import { createLocalApi } from "../../core/api";
import { openIdbStore } from "../../core/store.idb";

export const api = createLocalApi(openIdbStore());

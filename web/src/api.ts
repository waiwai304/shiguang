// 界面和本地数据层之间的唯一入口。数据默认只存在这台设备自己的本地存储里，没有账号；
// 云端备份要用户自己打开，内容先在这台设备上加密再上传（core/cloud.ts）。
import { createLocalApi } from "../../core/api";
import { openIdbStore } from "../../core/store.idb";

import { setDeviceTextGenerator } from "../../core/ai/device";
import { generateLocalText } from "./local-model-native";

setDeviceTextGenerator(generateLocalText);
export const api = createLocalApi(openIdbStore());

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerBuiltInSaverProviders = registerBuiltInSaverProviders;
const scorpio_saver_1 = require("scorpio.saver");
const scorpio_saver_file_1 = require("scorpio.saver.file");
const scorpio_saver_sqlite_1 = require("scorpio.saver.sqlite");
let registered = false;
/** 在应用组合入口显式注册内置 Saver Provider。 */
function registerBuiltInSaverProviders() {
    if (registered)
        return;
    (0, scorpio_saver_1.registerMemorySaverProvider)();
    (0, scorpio_saver_file_1.registerFileSaverProvider)();
    (0, scorpio_saver_sqlite_1.registerSqliteSaverProvider)();
    registered = true;
}

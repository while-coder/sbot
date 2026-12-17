"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.applyPort = applyPort;
exports.registerCommands = registerCommands;
const commander_1 = require("commander");
const child_process_1 = require("child_process");
const shared_1 = require("@sbot/shared");
const AutoStart_1 = require("../Core/AutoStart");
const Config_1 = require("../Core/Config");
const serviceClient_1 = require("./serviceClient");
/** 校验端口并保存；非法端口时回调 onInvalid */
function applyPort(portStr, onInvalid) {
    const port = Number(portStr);
    if (!Number.isInteger(port) || port <= 0 || port >= 65536) {
        onInvalid(`Invalid port: ${portStr}`);
        return;
    }
    Config_1.config.setHttpPort(port);
}
/** 以守护进程方式后台启动 sbot 服务（等价于 sbot -d） */
function startServiceDaemon() {
    const entry = require.resolve(shared_1.NPM_PACKAGE);
    const child = (0, child_process_1.spawn)(process.execPath, [entry, '-d'], {
        detached: true,
        stdio: 'ignore',
        windowsHide: true,
    });
    child.unref();
}
/** 注册所有 CLI 子命令（默认启动行为仍由入口 index.ts 处理） */
function registerCommands(program) {
    // 关闭服务命令
    program
        .command('stop')
        .description('关闭正在运行的 sbot 服务')
        .action(async () => {
        const port = Config_1.config.getHttpPort();
        if (await (0, serviceClient_1.shutdownService)(port)) {
            console.log('sbot 服务正在关闭...');
        }
        else {
            console.error('sbot 服务未运行或关闭失败');
            process.exit(1);
        }
    });
    // 设置端口命令：修改并保存端口，不启动服务
    program
        .command('port <port>')
        .description('设置 HTTP 服务端口并保存')
        .action((portStr) => {
        applyPort(portStr, msg => { console.error(msg); process.exit(1); });
        console.log(`Port updated to ${portStr}`);
    });
    // 查看状态
    program
        .command('status')
        .description('查看 sbot 运行状态')
        .action(async () => {
        const port = Config_1.config.getHttpPort();
        const [running, release] = await Promise.all([
            (0, serviceClient_1.isServiceRunning)(port),
            (0, shared_1.fetchLatestRelease)(),
        ]);
        const startup = (0, AutoStart_1.isAutoStartEnabled)();
        const currentVer = Config_1.config.pkg.version;
        let versionInfo = currentVer;
        if (release && (0, shared_1.compareSemver)(currentVer, release.tag) < 0) {
            versionInfo += ` (最新版: ${release.tag}, 可通过 sbot update 升级)`;
        }
        else if (release) {
            versionInfo += ` (已是最新)`;
        }
        console.log(`sbot 状态:`);
        console.log(`  运行状态: ${running ? '运行中' : '未运行'}`);
        console.log(`  HTTP 端口: ${port}`);
        console.log(`  开机自启动: ${startup ? '已开启' : '未开启'}`);
        console.log(`  版本: ${versionInfo}`);
        console.log(`  配置目录: ${Config_1.config.getConfigPath('.')}`);
    });
    // 更新到最新版本
    program
        .command('update')
        .alias('upgrade')
        .description('更新 sbot 到最新版本')
        .option('-f, --force', '即使已是最新版本也强制重新安装')
        .action(async (options) => {
        const currentVer = Config_1.config.pkg.version;
        console.log(`当前版本: v${currentVer}`);
        const release = await (0, shared_1.fetchLatestRelease)();
        if (!release) {
            console.error('无法获取最新版本信息，请检查网络连接');
            process.exit(1);
        }
        const cmp = (0, shared_1.compareSemver)(currentVer, release.tag);
        if (cmp >= 0 && !options.force) {
            console.log('已是最新版本，无需更新');
            return;
        }
        if (cmp < 0) {
            console.log(`发现新版本: ${release.tag}，开始更新...`);
        }
        else {
            console.log(`强制重新安装 ${release.tag}...`);
        }
        // 若服务正在运行，先请求关闭再升级，避免文件占用导致安装失败；升级成功后再后台重启
        const port = Config_1.config.getHttpPort();
        const wasRunning = await (0, serviceClient_1.isServiceRunning)(port);
        if (wasRunning) {
            console.log('检测到 sbot 服务正在运行，正在关闭...');
            const stopped = await (0, serviceClient_1.shutdownService)(port);
            if (!stopped) {
                console.error('关闭服务失败，请手动执行 sbot stop 后重试');
                process.exit(1);
            }
            console.log('已发送关闭请求，服务将在后台排空退出');
        }
        const child = (0, child_process_1.spawn)('npm', ['install', '-g', `${shared_1.NPM_PACKAGE}@latest`], {
            stdio: 'inherit',
            shell: true,
            windowsHide: true,
        });
        child.on('error', (err) => {
            console.error(`更新失败: ${err.message}`);
            process.exit(1);
        });
        child.on('exit', async (code) => {
            if (code === 0) {
                console.log(`更新完成，sbot 已升级到 ${release.tag}`);
                if (wasRunning) {
                    console.log('正在后台启动 sbot 服务...');
                    startServiceDaemon();
                    // 等待并确认服务启动
                    for (let i = 0; i < 20; i++) {
                        await (0, serviceClient_1.delay)(500);
                        if (await (0, serviceClient_1.isServiceRunning)(port)) {
                            console.log('sbot 服务已在后台启动');
                            return;
                        }
                    }
                    console.warn('服务启动较慢，可执行 sbot status 查看运行状态');
                }
                else {
                    console.log('可执行 sbot（或 sbot -d 后台运行）启动新版本');
                }
            }
            else {
                console.error(`更新失败，npm 退出码: ${code}`);
                process.exit(code ?? 1);
            }
        });
    });
    // 开机启动
    program
        .command('startup')
        .description('管理开机自启动')
        .addCommand(new commander_1.Command('enable')
        .description('开启开机自启动')
        .action(() => {
        try {
            (0, AutoStart_1.enableAutoStart)();
            console.log('已开启开机自启动');
        }
        catch (e) {
            console.error(`开启失败: ${e.message}`);
            process.exit(1);
        }
    }))
        .addCommand(new commander_1.Command('disable')
        .description('取消开机自启动')
        .action(() => {
        try {
            (0, AutoStart_1.disableAutoStart)();
            console.log('已取消开机自启动');
        }
        catch (e) {
            console.error(`取消失败: ${e.message}`);
            process.exit(1);
        }
    }))
        .addCommand(new commander_1.Command('status')
        .description('查看开机自启动状态')
        .action(() => {
        const enabled = (0, AutoStart_1.isAutoStartEnabled)();
        console.log(`开机自启动: ${enabled ? '已开启' : '未开启'}`);
    }));
}

"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.database = void 0;
const sequelize_1 = require("sequelize");
const scorpio_ai_1 = require("scorpio.ai");
const Config_1 = require("./Config");
const LoggerService_1 = require("./LoggerService");
// Channel/session/profile 的 CRUD + 跨表级联 + effective config 合并已迁移到
// Session/ChannelDataService.ts。本文件仅保留 schema、Row 类型、通用 query 工具。
const logger = LoggerService_1.LoggerService.getLogger("Database.ts");
const DBVersionName = "db_version";
const DBSchemaVersion = "open_id";
const DBVersion = `${Config_1.config.pkg.version}:${DBSchemaVersion}`;
class Database {
    running = false;
    dbConfig = null;
    sequelize;
    message;
    state;
    channelUser;
    channelSession;
    sessionProfile;
    usageLogs;
    async init() {
        this.running = false;
        // 获取数据库文件路径
        const dbStorage = Config_1.config.getConfigPath("database.sqlite");
        this.dbConfig = {
            type: "sqlite",
            storage: dbStorage,
        };
        logger.info(`Database config: ${JSON.stringify(this.dbConfig)}`);
        const sequelize = new sequelize_1.Sequelize({
            dialect: "sqlite",
            storage: dbStorage,
            logging: false,
            retry: {
                match: [/SQLITE_BUSY/],
                name: "query",
                max: 5,
            },
            pool: {
                max: 5,
                min: 0,
                idle: 20000,
            },
            query: {
                // ⚠️ raw: true 让所有 find* 跳过 Sequelize 的类型转换，BOOLEAN 列从 SQLite
                // 直接以 INTEGER 0/1（或 null）返回 —— 不是 false/true。
                // 后果：消费 Row 的代码不能用 `=== true`/`=== false`/`String(v) === "true"`
                // 这类严格比较；用真值检查（`if (v)`、`v ? a : b`、`!!v`）或显式 `Boolean(v)` 归一化。
                // 写回数据库不受影响（Sequelize 在 update/create 仍会校验列类型）。
                raw: true,
            },
            define: {
                timestamps: false,
            },
        });
        this.sequelize = sequelize;
        this.message = sequelize.define("message", {
            id: {
                type: sequelize_1.DataTypes.STRING(255),
                primaryKey: true,
                comment: "ID",
            },
            expireTime: {
                type: sequelize_1.DataTypes.BIGINT,
                comment: "过期时间",
            },
        }, {
            tableName: "message",
            timestamps: false,
            comment: "事件表",
        });
        this.state = sequelize.define("state", {
            key: {
                type: sequelize_1.DataTypes.STRING(255),
                primaryKey: true,
                comment: "Key",
            },
            value: {
                type: sequelize_1.DataTypes.STRING(255),
                allowNull: false,
                comment: "Value",
            },
        }, {
            tableName: "state",
            comment: "状态表",
            timestamps: false,
        });
        this.channelUser = sequelize.define("channel_user", {
            id: {
                type: sequelize_1.DataTypes.INTEGER,
                primaryKey: true,
                autoIncrement: true,
                comment: "自增ID",
            },
            channelId: {
                type: sequelize_1.DataTypes.STRING(64),
                allowNull: false,
                defaultValue: "",
                comment: "频道唯一ID",
            },
            userId: {
                type: sequelize_1.DataTypes.STRING(255),
                allowNull: false,
                defaultValue: "",
                comment: "用户ID",
            },
            openId: {
                type: sequelize_1.DataTypes.STRING(255),
                allowNull: false,
                defaultValue: "",
                comment: "用户OpenID",
            },
            userName: {
                type: sequelize_1.DataTypes.STRING(255),
                allowNull: false,
                defaultValue: "",
                comment: "用户名",
            },
            avatar: {
                type: sequelize_1.DataTypes.STRING(512),
                allowNull: false,
                defaultValue: "",
                comment: "用户头像URL",
            },
            userInfo: {
                type: sequelize_1.DataTypes.TEXT,
                allowNull: false,
                defaultValue: "",
                comment: "用户信息JSON",
            },
        }, {
            tableName: "channel_user",
            timestamps: false,
            comment: "用户表",
        });
        this.channelSession = sequelize.define("channel_session", {
            id: {
                type: sequelize_1.DataTypes.INTEGER,
                primaryKey: true,
                autoIncrement: true,
                comment: "自增ID",
            },
            channelId: {
                type: sequelize_1.DataTypes.STRING(64),
                allowNull: false,
                defaultValue: "",
                comment: "频道唯一ID",
            },
            sessionId: {
                type: sequelize_1.DataTypes.STRING(64),
                allowNull: false,
                defaultValue: "",
                comment: "会话唯一ID",
            },
            sessionName: {
                type: sequelize_1.DataTypes.STRING(255),
                allowNull: false,
                defaultValue: "",
                comment: "用户自定义会话名称（空字符串表示使用 autoSessionName）",
            },
            autoSessionName: {
                type: sequelize_1.DataTypes.STRING(255),
                allowNull: false,
                defaultValue: "",
                comment: "渠道自动获取的会话名称",
            },
            avatar: {
                type: sequelize_1.DataTypes.STRING(512),
                allowNull: false,
                defaultValue: "",
                comment: "会话头像URL",
            },
            profileId: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
                comment: "关联的 SessionProfile.id（doInitSession 自动建 auto profile）",
            },
            createdAt: {
                type: sequelize_1.DataTypes.BIGINT,
                allowNull: false,
                defaultValue: 0,
                comment: "创建时间戳(ms)",
            },
            metadata: {
                type: sequelize_1.DataTypes.TEXT,
                allowNull: false,
                defaultValue: "",
                comment: "渠道私有会话状态(JSON)，如钉钉 conversationType/senderStaffId；空串表示无",
            },
        }, {
            tableName: "channel_session",
            timestamps: false,
            comment: "频道会话表",
            indexes: [{ fields: ["profileId"] }],
        });
        this.sessionProfile = sequelize.define("session_profile", {
            id: {
                type: sequelize_1.DataTypes.INTEGER,
                primaryKey: true,
                autoIncrement: true,
                comment: "自增ID",
            },
            name: {
                type: sequelize_1.DataTypes.STRING(255),
                allowNull: false,
                defaultValue: "",
                comment: "Profile 显示名称（auto profile 可为空）",
            },
            autoForSessionId: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: true,
                defaultValue: null,
                comment: "非 null = 此 profile 是某 session 的 auto profile（admin 列表过滤掉）",
            },
            agentId: {
                type: sequelize_1.DataTypes.STRING(255),
                allowNull: true,
                defaultValue: null,
                comment: "Agent UUID，null = 跟随 ChannelConfig",
            },
            saver: {
                type: sequelize_1.DataTypes.STRING(255),
                allowNull: true,
                defaultValue: null,
                comment: "Saver UUID，null = 跟随 ChannelConfig",
            },
            workPath: {
                type: sequelize_1.DataTypes.STRING(1024),
                allowNull: true,
                defaultValue: null,
                comment: "工作目录路径",
            },
            streamVerbose: {
                type: sequelize_1.DataTypes.BOOLEAN,
                allowNull: true,
                defaultValue: null,
                comment: "是否输出中间消息和流式输出",
            },
            autoApproveAllTools: {
                type: sequelize_1.DataTypes.BOOLEAN,
                allowNull: true,
                defaultValue: null,
                comment: "是否自动批准所有工具",
            },
            disableWorkspaceContext: {
                type: sequelize_1.DataTypes.BOOLEAN,
                allowNull: true,
                defaultValue: null,
                comment: "是否关闭工作目录上下文自动注入",
            },
            disableWorkspaceSkills: {
                type: sequelize_1.DataTypes.BOOLEAN,
                allowNull: true,
                defaultValue: null,
                comment: "是否关闭工作目录 Skill 自动导入",
            },
            disableWorkspaceMcp: {
                type: sequelize_1.DataTypes.BOOLEAN,
                allowNull: true,
                defaultValue: null,
                comment: "是否关闭工作目录 MCP 自动导入",
            },
            approvalTimeout: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: true,
                defaultValue: null,
                comment: "Approval 等待超时（秒）",
            },
            approvalTimeoutValue: {
                type: sequelize_1.DataTypes.STRING(8),
                allowNull: true,
                defaultValue: null,
                comment: "Approval 超时默认结果",
            },
            askTimeout: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: true,
                defaultValue: null,
                comment: "Ask 等待超时（秒）",
            },
            askTimeoutMessage: {
                type: sequelize_1.DataTypes.TEXT,
                allowNull: true,
                defaultValue: null,
                comment: "Ask 超时抛回 LLM 的错误信息",
            },
            intentFilterMode: {
                type: sequelize_1.DataTypes.STRING(16),
                allowNull: true,
                defaultValue: null,
                comment: "意图过滤模式，null = 跟随 ChannelConfig",
            },
            intentModel: {
                type: sequelize_1.DataTypes.STRING(255),
                allowNull: true,
                defaultValue: null,
                comment: "意图识别模型 UUID",
            },
            intentPrompt: {
                type: sequelize_1.DataTypes.TEXT,
                allowNull: true,
                defaultValue: null,
                comment: "自定义意图过滤 prompt",
            },
            intentThreshold: {
                type: sequelize_1.DataTypes.FLOAT,
                allowNull: true,
                defaultValue: null,
                comment: "意图识别置信度阈值 (0-1)",
            },
            memory: {
                type: sequelize_1.DataTypes.STRING(64),
                allowNull: true,
                defaultValue: null,
                comment: "memoryProfiles 中的 UUID，null = 跟随 ChannelConfig",
            },
            agenda: {
                type: sequelize_1.DataTypes.STRING(64),
                allowNull: true,
                defaultValue: null,
                comment: "agendaProfiles 中的 UUID，null = 跟随 ChannelConfig",
            },
            inputTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
                comment: "累计输入 token 数",
            },
            outputTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
                comment: "累计输出 token 数",
            },
            totalTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
                comment: "累计总 token 数",
            },
            lastInputTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
                comment: "最后一次输入 token 数",
            },
            lastOutputTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
                comment: "最后一次输出 token 数",
            },
            lastTotalTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
                comment: "最后一次总 token 数",
            },
            createdAt: {
                type: sequelize_1.DataTypes.BIGINT,
                allowNull: false,
                defaultValue: 0,
                comment: "创建时间戳(ms)",
            },
        }, {
            tableName: "session_profile",
            timestamps: false,
            comment: "Session Profile 表（共享配置 + thread + token 统计）",
            indexes: [{ fields: ["autoForSessionId"], unique: true }],
        });
        this.usageLogs = sequelize.define("usage_logs", {
            id: {
                type: sequelize_1.DataTypes.INTEGER,
                primaryKey: true,
                autoIncrement: true,
            },
            date: {
                type: sequelize_1.DataTypes.STRING(10),
                allowNull: false,
            },
            timestamp: {
                type: sequelize_1.DataTypes.BIGINT,
                allowNull: false,
            },
            agentId: {
                type: sequelize_1.DataTypes.STRING,
                allowNull: false,
                defaultValue: "",
            },
            agentName: {
                type: sequelize_1.DataTypes.STRING,
                allowNull: false,
                defaultValue: "",
            },
            modelId: {
                type: sequelize_1.DataTypes.STRING,
                allowNull: false,
                defaultValue: "",
            },
            modelName: {
                type: sequelize_1.DataTypes.STRING,
                allowNull: false,
                defaultValue: "",
            },
            provider: {
                type: sequelize_1.DataTypes.STRING,
                allowNull: false,
                defaultValue: "",
            },
            channelId: {
                type: sequelize_1.DataTypes.STRING,
                allowNull: false,
                defaultValue: "",
            },
            sessionId: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            profileId: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            inputTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            outputTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            totalTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            cacheCreationTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
            cacheReadTokens: {
                type: sequelize_1.DataTypes.INTEGER,
                allowNull: false,
                defaultValue: 0,
            },
        }, {
            tableName: "usage_logs",
            timestamps: false,
            indexes: [
                { fields: ["date"] },
                { fields: ["agentId"] },
                { fields: ["modelId"] },
            ],
        });
        await this.sync();
    }
    get DBConfig() {
        return this.dbConfig;
    }
    async end() {
        this.running = false;
    }
    async wait() {
        if (this.dbConfig?.type === "sqlite") {
            while (this.running) {
                await scorpio_ai_1.TimeUtils.sleep(1);
            }
            this.running = true;
        }
    }
    async withLock(fn) {
        try {
            await this.wait();
            return await fn();
        }
        finally {
            this.running = false;
        }
    }
    async sync() {
        return this.withLock(async () => {
            await this.state.sync({ alter: true });
            const [data] = await this.state.findOrCreate({
                where: { key: DBVersionName },
                defaults: { value: "" },
            });
            const alter = data.value !== DBVersion;
            logger.info(`Syncing database schema alter:${alter} ${data.value} -> ${DBVersion}`);
            await this.message.sync({ alter });
            await this.channelUser.sync({ alter });
            await this.sessionProfile.sync({ alter });
            const queryInterface = this.sequelize.getQueryInterface();
            const profileTable = this.sessionProfile.getTableName();
            const profileColumns = await queryInterface.describeTable(profileTable);
            if (!profileColumns.agenda) {
                await queryInterface.addColumn(profileTable, "agenda", {
                    type: sequelize_1.DataTypes.STRING(64),
                    allowNull: true,
                    defaultValue: null,
                });
            }
            await this.channelSession.sync({ alter });
            await this.usageLogs.sync({ alter });
            await this.state.update({ value: DBVersion }, { where: { key: DBVersionName } });
            logger.info("Database schema sync completed");
        });
    }
    async findAll(db, options) {
        return this.withLock(() => db.findAll(options));
    }
    // 返回值 [返回数据,是否创建了新数据]
    async findOrCreate(db, options) {
        return this.withLock(() => db.findOrCreate(options));
    }
    // 返回值 数据  find by primary key
    async findByPk(db, key) {
        return this.withLock(() => db.findByPk(key));
    }
    /// 返回值 数据
    async findOne(db, options) {
        return this.withLock(() => db.findOne(options));
    }
    // 返回值 创建的数据
    async create(db, value) {
        return this.withLock(() => db.create(value));
    }
    async count(db, options) {
        return this.withLock(() => db.count(options));
    }
    // 返回值,只有一个值的数组 [更新行数]
    async update(db, value, options) {
        return this.withLock(() => db.update(value, options));
    }
    // 返回值 [返回数据,是否创建了新数据]
    async upsert(db, value, options) {
        return this.withLock(() => db.upsert(value, options));
    }
    async destroy(db, options) {
        return this.withLock(() => db.destroy(options));
    }
    async query(sql, options) {
        return this.withLock(() => this.sequelize.query(sql, options));
    }
    /** tid = String(profile.id)，token 统计直接在 profile 表 */
    async loadThreadUsages(channelThreadIds) {
        const result = {};
        const pick = (r) => ({
            inputTokens: r.inputTokens, outputTokens: r.outputTokens, totalTokens: r.totalTokens,
            lastInputTokens: r.lastInputTokens, lastOutputTokens: r.lastOutputTokens, lastTotalTokens: r.lastTotalTokens,
        });
        for (const tid of channelThreadIds) {
            const profileId = parseInt(tid, 10);
            if (isNaN(profileId))
                continue;
            const row = await this.findByPk(this.sessionProfile, profileId);
            if (row)
                result[tid] = pick(row);
        }
        return result;
    }
}
exports.database = new Database();

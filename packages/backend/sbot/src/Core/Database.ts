import { type DatabaseSync, type SQLInputValue } from "node:sqlite";
import { openSqlite, sqliteTransaction } from "scorpio.saver.sqlite";
import { ApprovalTimeoutValue, IntentFilterMode } from "@sbot/shared";
import { config } from "./Config";

export type MessageRow = {
  id: string;
  expireTime: number;
};

// thread id = String(profile.id)。saver / SessionService Map 都按这个 key 索引。
// 多个 ChannelSession 共享同一 SessionProfile 即共享 thread（跨 channel 也共享）。

export type StateRow = {
  key: string;
  value: string;
};

export type ChannelUserRow = {
  id: number;
  channelId: string; // 频道唯一ID
  userId: string;    // 用户唯一ID
  openId: string;    // 用户 OpenID
  userName: string;  // 用户名字
  avatar: string;    // 用户头像
  userInfo: string;  // 用户信息
};

/**
 * Session 表只保留"标识"信息：
 * - 所有可覆盖配置字段（agent/saver/...）都在 SessionProfileRow 上
 * - token 统计也在 profile 上（共享 profile 的 session 共享统计）
 * - 每个 session 对应一个 SessionProfile：
 *   - 默认是 auto profile（autoForSessionId == session.id），admin 不可见
 *   - 用户可手动切到一个 visible profile（共享配置 + thread）
 */
export type ChannelSessionRow = {
  id: number;
  channelId: string;
  sessionId: string;
  sessionName: string;          // 用户自定义名（空 = 跟随 autoSessionName）
  autoSessionName: string;      // 渠道自动获取的名字，doInitSession 维护
  avatar: string;
  profileId: number;            // 关联的 SessionProfile（NOT NULL，doInitSession 自动建 auto profile 并指向）
  createdAt: number;
  metadata: string;             // 渠道私有会话状态(JSON 字符串)，空串表示无
};

/**
 * SessionProfile：会话配置 + thread + token 统计的载体。
 * - autoForSessionId 非 null：此 profile 是某 session 的 auto profile（admin 列表过滤掉）
 * - autoForSessionId 为 null：visible profile，可被多个 session 共享
 * - thread id = String(profile.id)
 *
 * ⚠️ 三态布尔（streamVerbose/autoApproveAllTools/disableWorkspace*）运行时是 0/1/null。
 */
export type SessionProfileRow = {
  id: number;
  name: string;
  autoForSessionId: number | null;

  // ── 可覆盖 ChannelConfig 默认值的字段（null = 使用频道默认值） ──
  agentId: string | null;
  saver: string | null;
  workPath: string | null;


  streamVerbose: boolean | null;
  autoApproveAllTools: boolean | null;
  disableWorkspaceContext: boolean | null;
  disableWorkspaceSkills: boolean | null;
  disableWorkspaceMcp: boolean | null;

  approvalTimeout: number | null;
  approvalTimeoutValue: ApprovalTimeoutValue | null;
  askTimeout: number | null;
  askTimeoutMessage: string | null;

  intentFilterMode: IntentFilterMode | null;
  intentModel: string | null;
  intentPrompt: string | null;
  intentThreshold: number | null;

  memory: string | null;            // memoryProfiles 中的 UUID，null = 跟随 ChannelConfig
  agenda: string | null;            // agendaProfiles 中的 UUID，null = 跟随 ChannelConfig

  // ── 运行时统计 ──
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  lastInputTokens: number;
  lastOutputTokens: number;
  lastTotalTokens: number;

  createdAt: number;
};

export type UsageLogRow = {
  id: number;
  date: string;
  timestamp: number;
  agentId: string;
  agentName: string;
  modelId: string;
  modelName: string;
  provider: string;
  channelId: string;
  sessionId: number;        // channel_session.id，区分发送方
  profileId: number;        // session_profile.id，profile/thread 维度聚合
  inputTokens: number;
  outputTokens: number;
  totalTokens: number;
  cacheCreationTokens: number;
  cacheReadTokens: number;
};

export type ThreadUsage = {
  inputTokens: number; outputTokens: number; totalTokens: number;
  lastInputTokens: number; lastOutputTokens: number; lastTotalTokens: number;
};

type Values = Record<string, SQLInputValue | boolean | undefined>;
type Table = "channel_user" | "channel_session" | "session_profile" | "usage_logs";

function bindings(values: Values) {
  return Object.entries(values).filter(([, value]) => value !== undefined)
    .map(([key, value]) => [key, typeof value === "boolean" ? Number(value) : value!] as const);
}

class Database {
  private db!: DatabaseSync;

  init() {
    this.db = openSqlite(config.getConfigPath("database.sqlite"));
    this.db.exec(`
      CREATE TABLE IF NOT EXISTS message (
        id VARCHAR(255) PRIMARY KEY,
        expireTime BIGINT
      );
      CREATE TABLE IF NOT EXISTS state (
        key VARCHAR(255) PRIMARY KEY,
        value VARCHAR(255) NOT NULL
      );
      CREATE TABLE IF NOT EXISTS channel_user (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channelId VARCHAR(64) NOT NULL DEFAULT '',
        userId VARCHAR(255) NOT NULL DEFAULT '',
        openId VARCHAR(255) NOT NULL DEFAULT '',
        userName VARCHAR(255) NOT NULL DEFAULT '',
        avatar VARCHAR(512) NOT NULL DEFAULT '',
        userInfo TEXT NOT NULL DEFAULT ''
      );
      CREATE TABLE IF NOT EXISTS channel_session (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        channelId VARCHAR(64) NOT NULL DEFAULT '',
        sessionId VARCHAR(64) NOT NULL DEFAULT '',
        sessionName VARCHAR(255) NOT NULL DEFAULT '',
        autoSessionName VARCHAR(255) NOT NULL DEFAULT '',
        avatar VARCHAR(512) NOT NULL DEFAULT '',
        profileId INTEGER NOT NULL DEFAULT 0,
        createdAt BIGINT NOT NULL DEFAULT 0,
        metadata TEXT NOT NULL DEFAULT ''
      );
      CREATE INDEX IF NOT EXISTS channel_session_profile_id ON channel_session (profileId);
      CREATE TABLE IF NOT EXISTS session_profile (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name VARCHAR(255) NOT NULL DEFAULT '',
        autoForSessionId INTEGER DEFAULT NULL,
        agentId VARCHAR(255) DEFAULT NULL,
        saver VARCHAR(255) DEFAULT NULL,
        workPath VARCHAR(1024) DEFAULT NULL,
        streamVerbose TINYINT(1) DEFAULT NULL,
        autoApproveAllTools TINYINT(1) DEFAULT NULL,
        disableWorkspaceContext TINYINT(1) DEFAULT NULL,
        disableWorkspaceSkills TINYINT(1) DEFAULT NULL,
        disableWorkspaceMcp TINYINT(1) DEFAULT NULL,
        approvalTimeout INTEGER DEFAULT NULL,
        approvalTimeoutValue VARCHAR(8) DEFAULT NULL,
        askTimeout INTEGER DEFAULT NULL,
        askTimeoutMessage TEXT DEFAULT NULL,
        intentFilterMode VARCHAR(16) DEFAULT NULL,
        intentModel VARCHAR(255) DEFAULT NULL,
        intentPrompt TEXT DEFAULT NULL,
        intentThreshold FLOAT DEFAULT NULL,
        memory VARCHAR(64) DEFAULT NULL,
        agenda VARCHAR(64) DEFAULT NULL,
        inputTokens INTEGER NOT NULL DEFAULT 0,
        outputTokens INTEGER NOT NULL DEFAULT 0,
        totalTokens INTEGER NOT NULL DEFAULT 0,
        lastInputTokens INTEGER NOT NULL DEFAULT 0,
        lastOutputTokens INTEGER NOT NULL DEFAULT 0,
        lastTotalTokens INTEGER NOT NULL DEFAULT 0,
        createdAt BIGINT NOT NULL DEFAULT 0
      );
      CREATE UNIQUE INDEX IF NOT EXISTS session_profile_auto_for_session_id ON session_profile (autoForSessionId);
      CREATE TABLE IF NOT EXISTS usage_logs (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        date VARCHAR(10) NOT NULL,
        timestamp BIGINT NOT NULL,
        agentId VARCHAR(255) NOT NULL DEFAULT '',
        agentName VARCHAR(255) NOT NULL DEFAULT '',
        modelId VARCHAR(255) NOT NULL DEFAULT '',
        modelName VARCHAR(255) NOT NULL DEFAULT '',
        provider VARCHAR(255) NOT NULL DEFAULT '',
        channelId VARCHAR(255) NOT NULL DEFAULT '',
        sessionId INTEGER NOT NULL DEFAULT 0,
        profileId INTEGER NOT NULL DEFAULT 0,
        inputTokens INTEGER NOT NULL DEFAULT 0,
        outputTokens INTEGER NOT NULL DEFAULT 0,
        totalTokens INTEGER NOT NULL DEFAULT 0,
        cacheCreationTokens INTEGER NOT NULL DEFAULT 0,
        cacheReadTokens INTEGER NOT NULL DEFAULT 0
      );
      CREATE INDEX IF NOT EXISTS usage_logs_date ON usage_logs (date);
      CREATE INDEX IF NOT EXISTS usage_logs_agent_id ON usage_logs (agentId);
      CREATE INDEX IF NOT EXISTS usage_logs_model_id ON usage_logs (modelId);
    `);
  }

  close() {
    this.db.close();
  }

  all<T>(sql: string, ...args: SQLInputValue[]): T[] {
    return this.db.prepare(sql).all(...args) as T[];
  }

  get<T>(sql: string, ...args: SQLInputValue[]): T | null {
    return this.db.prepare(sql).get(...args) as T ?? null;
  }

  run(sql: string, ...args: SQLInputValue[]) {
    return this.db.prepare(sql).run(...args);
  }

  create<T>(table: Table, values: Values): T {
    const fields = bindings(values);
    const columns = fields.map(([key]) => key).join(", ");
    const placeholders = fields.map(() => "?").join(", ");
    return this.get<T>(`INSERT INTO ${table} (${columns}) VALUES (${placeholders}) RETURNING *`,
      ...fields.map(([, value]) => value))!;
  }

  update(table: Table, id: number, values: Values) {
    const fields = bindings(values);
    if (!fields.length) return;
    const assignments = fields.map(([key]) => `${key} = ?`).join(", ");
    this.run(`UPDATE ${table} SET ${assignments} WHERE id = ?`, ...fields.map(([, value]) => value), id);
  }

  transaction<T>(fn: () => T): T {
    return sqliteTransaction(this.db, fn);
  }

  findOrCreate<T>(table: "channel_session" | "channel_user", key: Record<string, string>, defaults: Values): [T, boolean] {
    const where = Object.keys(key).map(column => `${column} = ?`).join(" AND ");
    const row = this.get<T>(`SELECT * FROM ${table} WHERE ${where}`, ...Object.values(key));
    return row ? [row, false] : [this.create<T>(table, { ...key, ...defaults }), true];
  }

  sessionCount(profileId: number): number {
    return this.get<{ count: number }>("SELECT COUNT(*) AS count FROM channel_session WHERE profileId = ?", profileId)!.count;
  }

  recordUsage(row: Omit<UsageLogRow, "id">) {
    sqliteTransaction(this.db, () => {
      this.create("usage_logs", row);
      const { inputTokens, outputTokens, totalTokens, profileId } = row;
      this.db.prepare(`
        UPDATE session_profile SET
          inputTokens = inputTokens + @inputTokens, lastInputTokens = @inputTokens,
          outputTokens = outputTokens + @outputTokens, lastOutputTokens = @outputTokens,
          totalTokens = totalTokens + @totalTokens, lastTotalTokens = @totalTokens
        WHERE id = @profileId
      `).run({ inputTokens, outputTokens, totalTokens, profileId });
    });
  }

  loadThreadUsages(channelThreadIds: string[]): Record<string, ThreadUsage> {
    const result: Record<string, ThreadUsage> = {};
    const query = this.db.prepare(`
      SELECT inputTokens, outputTokens, totalTokens, lastInputTokens, lastOutputTokens, lastTotalTokens
      FROM session_profile WHERE id = ?
    `);
    for (const tid of channelThreadIds) {
      const profileId = parseInt(tid, 10);
      if (isNaN(profileId)) continue;
      const row = query.get(profileId);
      if (row) result[tid] = row as ThreadUsage;
    }
    return result;
  }
}
export const database = new Database();

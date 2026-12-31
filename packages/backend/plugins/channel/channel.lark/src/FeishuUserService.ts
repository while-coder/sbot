import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import path from 'node:path';
import { FeishuConfigStore } from './FeishuConfigStore';
import { setTimeout as delay } from 'node:timers/promises';

export const feishuPath = '/api/feishu/:channelId';

const apiOrigin = 'https://open.feishu.cn';
const accountsOrigin = 'https://accounts.feishu.cn';
const userSend = ['im:message', 'im:message.send_as_user'];
const botSend = ['im:message:send_as_bot'];
const details = {
    get_group: ['im:chat:read'],
    get_group_members: ['im:chat.members:read'],
    get_user: ['contact:contact.base:readonly', 'contact:user.base:readonly'],
    user_email: ['contact:user.email:readonly'],
    user_employee: ['contact:user.employee:readonly'],
    user_phone: ['contact:user.phone:readonly'],
};
const optionalFields = {
    user_email: ['email'],
    user_employee: ['status', 'city', 'country', 'work_station', 'join_time', 'is_tenant_manager',
        'employee_no', 'employee_type', 'custom_attrs', 'enterprise_email', 'job_title'],
    user_phone: ['mobile', 'mobile_visible'],
};
const scopeMap = {
    app: { chats: ['im:chat:read'], users: ['contact:user.id:readonly'], ...details, text: botSend, file: [...botSend, 'im:resource'] },
    user: { chats: ['im:chat:read'], users: ['contact:user:search'], ...details, text: userSend, file: [...userSend, 'im:resource'] },
};
export type Identity = keyof typeof scopeMap;
export type Action = keyof typeof scopeMap.app;
type Selection = { app: Action[]; user: Action[]; refresh: boolean };

function selection(input: any): Selection {
    function actions(value: unknown): Action[] {
        if (!Array.isArray(value) || value.some(item => typeof item !== 'string' || !Object.hasOwn(scopeMap.app, item))) {
            throw new FeishuError('Invalid Feishu feature selection');
        }
        if (!value.includes('get_user') && value.some(item => Object.hasOwn(optionalFields, item))) {
            throw new FeishuError('Enable user details before selecting additional fields');
        }
        return [...new Set<Action>(value)];
    }
    const app = actions(input?.app);
    const user = actions(input?.user);
    return { app, user, refresh: user.length > 0 && input.refresh === true };
}

export function appLookupField(query: string) {
    if (/^[^@\s]+@[^@\s]+$/.test(query)) return 'emails';
    if (/^\+?\d{5,15}$/.test(query)) return 'mobiles';
}

function userScopes(features: Selection) {
    const scopes = new Set(features.user.flatMap(action => scopeMap.user[action]));
    if (features.refresh) scopes.add('offline_access');
    return [...scopes];
}


type DeviceAuthorization = { url: string; userCode: string };
type Flow = { controller: AbortController; authorization?: DeviceAuthorization };
type Tokens = {
    accessToken: string;
    expiresAt: number;
    refreshToken?: string;
    refreshExpiresAt: number;
    scope: string[];
};
type Account = { openId: string; name: string };
type Grant = { tokens: Tokens; account: Account; refreshing?: Promise<Tokens> };
type AppConfig = { clientId: string; clientSecret: string };
type Session = {
    features: Selection;
    tenant?: { token: string; expiresAt: number };
    loading?: Promise<string>;
    app: AppConfig;
    flow?: Flow;
    authorizationError?: string;
    grant?: Grant;
};
type Recipient = { type: 'chat_id' | 'open_id'; id: string };
type OutgoingMessage = { text: string } | { file: { buffer: Buffer; originalname: string } };

export class FeishuError extends Error {
    constructor(message: string, readonly status = 400, readonly feishuCode?: number) {
        super(message);
    }
}

export function validateFeishuConfigOrigin(origin: string | undefined) {
    let url: URL;
    try {
        url = new URL(origin ?? '');
    } catch {
        throw new FeishuError('Open Feishu settings from the sbot admin UI');
    }
    const localHttp = url.protocol === 'http:' && ['localhost', '127.0.0.1', '[::1]'].includes(url.hostname);
    if ((!localHttp && url.protocol !== 'https:') || url.origin !== origin) {
        throw new FeishuError('Open the sbot admin UI over HTTPS or local HTTP to configure Feishu');
    }
}

async function requestJson(url: string, operation: string, options: RequestInit) {
    try {
        const timeout = AbortSignal.timeout(60_000);
        const signal = options.signal ? AbortSignal.any([timeout, options.signal]) : timeout;
        const response = await fetch(url, { ...options, redirect: 'error', signal });
        const data = await response.json() as Record<string, any> | null;
        return { response, data };
    } catch {
        const retryHint = operation === 'message send' ? ' Check Feishu before retrying.' : '';
        throw new FeishuError(`Feishu ${operation} did not return a response.${retryHint}`, 502);
    }
}

async function call(url: string, operation: string, options: RequestInit) {
    const { response, data } = await requestJson(url, operation, options);
    if (!response.ok || data?.code !== 0) {
        // Feishu may echo request values in its error descriptions. Expose only the numeric code.
        const code = typeof data?.code === 'number' && data.code !== 0 ? data.code : undefined;
        throw new FeishuError(`Feishu ${operation} failed (${code ?? `HTTP ${response.status}`})`, 502, code);
    }
    return data;
}

function seconds(value: unknown, fallback: number) {
    return typeof value === 'number' && Number.isSafeInteger(value) && value > 0 ? value : fallback;
}

function parseTokens(data: any): Tokens {
    if (typeof data?.access_token !== 'string' || !data.access_token ||
        (data.token_type && String(data.token_type).toLowerCase() !== 'bearer')) {
        throw new FeishuError('Feishu did not return a valid user access token', 502);
    }
    return {
        accessToken: data.access_token,
        expiresAt: Date.now() + seconds(data.expires_in, 7200) * 1000,
        refreshToken: typeof data.refresh_token === 'string' ? data.refresh_token : undefined,
        refreshExpiresAt: Date.now() + seconds(data.refresh_token_expires_in, 604800) * 1000,
        scope: typeof data.scope === 'string' ? data.scope.split(/\s+/) : [],
    };
}

async function exchange({ clientId, clientSecret }: AppConfig, params: Record<string, string>): Promise<Tokens> {
    const data = await call(`${accountsOrigin}/oauth/v3/token`, 'token exchange', {
        method: 'POST',
        body: new URLSearchParams({ client_id: clientId, client_secret: clientSecret, ...params }),
    });
    return parseTokens(data);
}

function verificationUrl(data: any) {
    const url = data?.verification_uri_complete || data?.verification_uri;
    try {
        const parsed = new URL(url);
        if (parsed.origin === accountsOrigin && !parsed.username && !parsed.password) return parsed.href;
    } catch {
        // Reject malformed or unexpected verification URLs before presenting them to the browser.
    }
    throw new FeishuError('Feishu returned an invalid device authorization URL', 502);
}

function bearer(token: string) {
    return { Authorization: `Bearer ${token}` };
}

function grantAlive(tokens: Tokens) {
    return tokens.expiresAt > Date.now() || Boolean(tokens.refreshToken && tokens.refreshExpiresAt > Date.now());
}

export class FeishuUserService {
    private session?: Session;
    private generation = 0;

    constructor(private readonly store?: FeishuConfigStore) {}

    private load(): Session | undefined {
        const active = this.session;
        if (active) return active;
        try {
            const saved = this.store?.read();
            if (!saved) return;
            const session: Session = { app: saved.app, features: selection(saved.features) };
            if (saved.grant && session.features.user.length && grantAlive(saved.grant.tokens)) {
                session.grant = saved.grant;
            }
            this.session = session;
            return session;
        } catch {
            throw new FeishuError('Could not read the saved Feishu configuration', 500);
        }
    }

    private persist(session: Session) {
        const { app, features, grant } = session;
        try {
            this.store?.write({ app, features, grant: grant && { account: grant.account, tokens: grant.tokens } });
        } catch {
            throw new FeishuError('Could not save the Feishu configuration', 500);
        }
    }

    private save(session: Session) {
        this.persist(session);
        this.session?.flow?.controller.abort();
        this.session = session;
    }

    status() {
        const session = this.load();
        const grant = session?.grant;
        const authorized = grant && grantAlive(grant.tokens) ? grant : undefined;
        return {
            scopeMap,
            features: session?.features ?? { app: [], user: [], refresh: false },
            appId: session?.app.clientId ?? null,
            authorization: session?.flow?.authorization ?? null,
            authorizationError: session?.authorizationError ?? null,
            account: authorized?.account ?? null,
        };
    }

    async configure(clientId: string, secret?: string) {
        const generation = this.generation;
        const previous = this.load();
        const clientSecret = secret || (previous?.app.clientId === clientId ? previous.app.clientSecret : undefined);
        if (!clientSecret) throw new FeishuError('Enter the Feishu App Secret');
        if (previous?.app.clientId === clientId && previous.app.clientSecret === clientSecret) {
            return this.status();
        }
        const session: Session = {
            app: { clientId, clientSecret },
            features: { app: [], user: [], refresh: false },
        };
        await this.tenantToken(session);
        if (generation !== this.generation || previous !== this.session) throw new FeishuError('Feishu configuration changed', 409);
        this.save(session);
        return this.status();
    }

    applyPermissions(clientId: string, input: unknown) {
        const previous = this.load();
        if (!previous || previous.app.clientId !== clientId) throw new FeishuError('Check your Feishu app settings first', 409);
        const features = selection(input);
        if (!features.app.length && !features.user.length) throw new FeishuError('Select at least one Feishu feature');
        const session: Session = { app: previous.app, tenant: previous.tenant, features };
        const grant = previous.grant;
        if (grant && grantAlive(grant.tokens) && features.user.length && previous.features.refresh === features.refresh &&
            userScopes(features).every(scope => grant.tokens.scope.includes(scope))) {
            session.grant = grant;
        }
        this.save(session);
        return this.status();
    }

    private async tenantToken(session: Session) {
        if (session.tenant && session.tenant.expiresAt > Date.now()) return session.tenant.token;
        session.loading ??= call(`${apiOrigin}/open-apis/auth/v3/tenant_access_token/internal`, 'app authentication', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ app_id: session.app.clientId, app_secret: session.app.clientSecret }),
        }).then(data => {
            const token = data.tenant_access_token;
            if (typeof token !== 'string' || !token) throw new FeishuError('Invalid Feishu app token', 502);
            session.tenant = { token, expiresAt: Date.now() + (seconds(data.expire, 7200) - 60) * 1000 };
            return token;
        }).finally(() => { delete session.loading; });
        return session.loading;
    }

    async begin() {
        const session = this.load();
        if (!session) throw new FeishuError('Configure your Feishu app first');
        const scopes = userScopes(session.features);
        if (!scopes.length) throw new FeishuError('No user features selected', 403);
        if (session.flow?.authorization) return this.status();
        if (session.flow) throw new FeishuError('Feishu authorization is starting', 409);

        const { clientId, clientSecret } = session.app;
        const flow: Flow = { controller: new AbortController() };
        session.flow = flow;
        delete session.authorizationError;
        const credentials = Buffer.from(`${clientId}:${clientSecret}`).toString('base64');
        try {
            const { response, data } = await requestJson(`${accountsOrigin}/oauth/v1/device_authorization`, 'device authorization', {
                method: 'POST',
                headers: { Authorization: `Basic ${credentials}` },
                body: new URLSearchParams({ client_id: clientId, scope: scopes.join(' ') }),
                signal: flow.controller.signal,
            });
            flow.controller.signal.throwIfAborted();
            if (!response.ok || data?.error || typeof data?.device_code !== 'string' || !data.device_code) {
                const code = typeof data?.code === 'number' ? data.code : `HTTP ${response.status}`;
                throw new FeishuError(`Feishu device authorization failed (${code}). Check the app credentials and permissions.`, 502);
            }
            const expiresAt = Date.now() + seconds(data.expires_in, 240) * 1000;
            flow.authorization = {
                url: verificationUrl(data),
                userCode: typeof data.user_code === 'string' ? data.user_code : '',
            };
            void this.pollDevice(session, flow, data.device_code, seconds(data.interval, 5) * 1000, expiresAt);
            return this.status();
        } catch (error) {
            if (session.flow === flow) delete session.flow;
            if (flow.controller.signal.aborted) throw new FeishuError('Feishu authorization was cancelled', 409);
            throw error;
        }
    }

    private async pollDevice(session: Session, flow: Flow, deviceCode: string, interval: number, expiresAt: number) {
        const signal = flow.controller.signal;
        try {
            const tokens = await this.waitForDeviceToken(session.app, deviceCode, interval, expiresAt, signal);
            const missing = userScopes(session.features).filter(scope => scope !== 'offline_access' && !tokens.scope.includes(scope));
            if (missing.length) throw new FeishuError('Missing Feishu permissions: ' + missing.join(', '));
            if (!session.features.refresh) tokens.refreshToken = undefined;
            else if (!tokens.refreshToken) throw new FeishuError('Feishu did not grant offline_access');
            const user = (await call(`${apiOrigin}/open-apis/authen/v1/user_info`, 'user lookup', {
                headers: bearer(tokens.accessToken),
                signal,
            })).data;
            if (typeof user?.open_id !== 'string' || !user.open_id) {
                throw new FeishuError('Feishu did not return the authorized account', 502);
            }
            if (session.flow === flow && !signal.aborted) {
                const grant = { tokens, account: { openId: user.open_id, name: user.name || user.open_id } };
                this.persist({ ...session, grant });
                session.grant = grant;
            }
        } catch (error) {
            if (session.flow === flow && !signal.aborted) {
                session.authorizationError = error instanceof FeishuError ? error.message : 'Feishu authorization failed';
            }
        } finally {
            if (session.flow === flow) {
                delete session.flow;
            }
        }
    }

    private async waitForDeviceToken({ clientId, clientSecret }: AppConfig, deviceCode: string, interval: number, expiresAt: number, signal: AbortSignal) {
        const body = new URLSearchParams({
            grant_type: 'urn:ietf:params:oauth:grant-type:device_code',
            device_code: deviceCode,
            client_id: clientId,
            client_secret: clientSecret,
        });
        while (Date.now() < expiresAt) {
            await delay(Math.min(interval, expiresAt - Date.now()), undefined, { signal, ref: false });
            const remaining = expiresAt - Date.now();
            if (remaining <= 0) break;
            const pollSignal = AbortSignal.any([signal, AbortSignal.timeout(Math.min(remaining, 60_000))]);
            const result = await requestJson(`${accountsOrigin}/oauth/v3/token`, 'device token exchange', {
                method: 'POST', body, signal: pollSignal,
            }).catch(() => undefined);
            signal.throwIfAborted();
            if (!result || result.response.status === 429 || result.response.status >= 500 || result.data?.error === 'slow_down') {
                interval += 5000;
                continue;
            }
            const { response, data } = result;
            if (data?.error === 'authorization_pending') continue;
            if (data?.error === 'access_denied') throw new FeishuError('Feishu authorization was denied');
            if (data?.error === 'expired_token' || data?.error === 'invalid_grant') break;
            if (response.ok && !data?.error && (data?.code === undefined || data.code === 0)) return parseTokens(data);
            const code = typeof data?.code === 'number' ? data.code : `HTTP ${response.status}`;
            throw new FeishuError(`Feishu token exchange failed (${code})`, 502);
        }
        throw new FeishuError('Feishu authorization expired. Start again to get a new code.');
    }

    cancelAuthorization() {
        const session = this.session;
        if (session) {
            session.flow?.controller.abort();
            delete session.flow;
            delete session.authorizationError;
        }
        return this.status();
    }

    disconnect() {
        const session = this.load();
        if (!session) return;
        this.persist({ ...session, grant: undefined });
        delete session.grant;
        this.cancelAuthorization();
    }

    clear() {
        this.generation++;
        this.store?.remove();
        this.session?.flow?.controller.abort();
        delete this.session;
    }

    bindChat() {
        let session: Session | undefined;
        try {
            session = this.load();
        } catch {
            // A damaged configuration should not block ordinary chat. Settings shows the error.
            return;
        }
        if (!session) return;
        const grant = session.grant && grantAlive(session.grant.tokens) ? session.grant : undefined;
        if (!session.features.app.length && !grant) return;
        const enabled = { app: [...session.features.app], user: grant ? [...session.features.user] : [] };
        const senders = { app: session.app.clientId, user: grant?.account.openId };
        const check = (identity: Identity, action: Action, signal?: AbortSignal) => {
            signal?.throwIfAborted();
            if (this.session !== session || (identity === 'user' && session.grant !== grant)) {
                throw new FeishuError('Feishu configuration or account changed. Start a new request.', 409);
            }
            if ((identity !== 'app' && identity !== 'user') || !enabled[identity].includes(action)) {
                throw new FeishuError('Feishu action is disabled or requires authorization', 403);
            }
        };
        const access = async (identity: Identity, action: Action, signal?: AbortSignal) => {
            check(identity, action, signal);
            let token: string;
            if (identity === 'app') {
                token = await this.tenantToken(session);
            } else {
                if (!grant) throw new FeishuError('Authorize Feishu first', 401);
                const tokens = grant.tokens.expiresAt > Date.now() ? grant.tokens : await this.refresh(grant);
                if (!scopeMap.user[action].every(scope => tokens.scope.includes(scope))) {
                    throw new FeishuError('Missing Feishu permissions. Authorize again.', 403);
                }
                token = tokens.accessToken;
            }
            check(identity, action, signal);
            return bearer(token);
        };
        return {
            enabled, senders, account: grant?.account,
            searchChats: async (identity: Identity, query: string, pageToken?: string, signal?: AbortSignal) => {
                const headers = await access(identity, 'chats', signal);
                const result = await this.searchChats(headers, query, pageToken, signal);
                check(identity, 'chats', signal);
                return result;
            },
            searchUsers: async (identity: Identity, query: string, pageToken?: string, signal?: AbortSignal) => {
                const headers = await access(identity, 'users', signal);
                const result = await this.searchUsers(identity, headers, query, pageToken, signal);
                check(identity, 'users', signal);
                return result;
            },
            getUser: async (identity: Identity, openId: string, signal?: AbortSignal) => {
                const headers = await access(identity, 'get_user', signal);
                const url = `${apiOrigin}/open-apis/contact/v3/users/${encodeURIComponent(openId)}?user_id_type=open_id`;
                const { data } = await call(url, 'get user', { headers, signal });
                check(identity, 'get_user', signal);
                if (!data?.user) throw new FeishuError('Feishu returned no user details');
                // App credentials and reused grants can cover more fields than the current selection.
                const profile = { ...data.user };
                for (const option of Object.keys(optionalFields) as (keyof typeof optionalFields)[]) {
                    if (!enabled[identity].includes(option)) {
                        for (const field of optionalFields[option]) delete profile[field];
                    }
                }
                return profile;
            },
            getGroupMembers: async (identity: Identity, chatId: string, pageToken?: string, signal?: AbortSignal) => {
                const headers = await access(identity, 'get_group_members', signal);
                const url = new URL(`/open-apis/im/v1/chats/${encodeURIComponent(chatId)}/members`, apiOrigin);
                url.searchParams.set('member_id_type', 'open_id');
                url.searchParams.set('page_size', '50');
                if (pageToken) url.searchParams.set('page_token', pageToken);
                const { data } = await call(url.href, 'get group members', { headers, signal });
                check(identity, 'get_group_members', signal);
                const items = (data?.items ?? []).map((member: { member_id: string; name?: string }) => ({
                    remoteId: member.member_id, recipientType: 'open_id', name: member.name ?? '',
                }));
                return { items, nextPageToken: data?.has_more ? data.page_token : undefined };
            },
            getGroup: async (identity: Identity, chatId: string, signal?: AbortSignal) => {
                const headers = await access(identity, 'get_group', signal);
                const url = `${apiOrigin}/open-apis/im/v1/chats/${encodeURIComponent(chatId)}?user_id_type=open_id`;
                const { data } = await call(url, 'get group', { headers, signal });
                check(identity, 'get_group', signal);
                if (!data) throw new FeishuError('Feishu returned no group details');
                return data;
            },
            send: async (identity: Identity, recipient: Recipient, message: OutgoingMessage, signal?: AbortSignal) => {
                const action = 'file' in message ? 'file' : 'text';
                const headers = await access(identity, action, signal);
                return this.sendAuthorized(headers, recipient, message, () => check(identity, action, signal), signal);
            },
        };
    }

    private refresh(grant: Grant) {
        const { refreshToken, refreshExpiresAt } = grant.tokens;
        if (!refreshToken || refreshExpiresAt <= Date.now()) {
            throw new FeishuError('Feishu authorization expired. Authorize again.', 401);
        }
        const session = this.session;
        if (session?.grant !== grant) throw new FeishuError('Feishu authorization changed', 409);
        grant.refreshing ??= exchange(session.app, { grant_type: 'refresh_token', refresh_token: refreshToken })
            .then(tokens => {
                if (this.session?.grant !== grant) throw new FeishuError('Feishu authorization changed', 409);
                grant.tokens = tokens;
                this.persist(this.session);
                return tokens;
            }).catch(error => {
                if (error instanceof FeishuError && [20026, 20037, 20064, 20073].includes(error.feishuCode ?? 0)) {
                    if (this.session?.grant === grant) this.disconnect();
                    throw new FeishuError('Feishu authorization expired or was revoked. Authorize again.', 401);
                }
                throw error;
            }).finally(() => { delete grant.refreshing; });
        return grant.refreshing;
    }

    async send(sender: string, recipient: Recipient, message: OutgoingMessage) {
        const bound = this.bindChat();
        if (!bound || !sender) throw new FeishuError('Configure Feishu first', 401);
        const identity = sender === bound.senders.app ? 'app' : 'user';
        if (bound.senders[identity] !== sender) throw new FeishuError('Feishu sender changed', 409);
        return bound.send(identity, recipient, message);
    }

    private async searchUsers(identity: Identity, headers: ReturnType<typeof bearer>, query: string, pageToken?: string, signal?: AbortSignal) {
        if (identity === 'app') {
            const field = appLookupField(query);
            if (!field) throw new FeishuError('App lookup requires an email address or mobile number');
            const { data } = await call(`${apiOrigin}/open-apis/contact/v3/users/batch_get_id?user_id_type=open_id`, 'user lookup', {
                method: 'POST', signal,
                headers: { ...headers, 'Content-Type': 'application/json' },
                body: JSON.stringify({ [field]: [query] }),
            });
            const id = data?.user_list?.[0]?.user_id;
            return { users: typeof id === 'string' && /^ou_[\w-]+$/.test(id) ? [{ openId: id, name: query }] : [] };
        }
        const url = new URL('/open-apis/search/v1/user', apiOrigin);
        url.searchParams.set('query', query);
        if (pageToken) url.searchParams.set('page_token', pageToken);
        const { data } = await call(url.href, 'user search', { headers, signal });
        const users: { openId: string; name: string }[] = (Array.isArray(data?.users) ? data.users : []).flatMap((item: any) =>
            typeof item?.open_id === 'string' && /^ou_[\w-]+$/.test(item.open_id)
                ? [{ openId: item.open_id as string, name: typeof item.name === 'string' ? item.name : '' }] : []);
        return { users, nextPageToken: data?.has_more ? data.page_token : undefined };
    }

    private async searchChats(headers: ReturnType<typeof bearer>, query: string, pageToken?: string, signal?: AbortSignal) {
        const url = new URL('/open-apis/im/v2/chats/search', apiOrigin);
        url.searchParams.set('page_size', '20');
        if (pageToken) url.searchParams.set('page_token', pageToken);
        const { data } = await call(url.href, 'chat search', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            body: JSON.stringify({
                query: query.includes('-') ? JSON.stringify(query.replace(/^"(.*)"$/, '$1')) : query,
                filter: { disable_search_by_user: true },
            }),
            signal,
        });
        const chats: { chatId: string; name: string; external: boolean }[] = (Array.isArray(data?.items) ? data.items : []).flatMap((item: any) => {
            const chat = item?.meta_data;
            if (typeof chat?.chat_id !== 'string' || !/^oc_[\w-]{1,128}$/.test(chat.chat_id)) return [];
            return [{ chatId: chat.chat_id as string, name: typeof chat.name === 'string' ? chat.name : '', external: chat.external === true }];
        });
        const next = data?.page_token || data?.next_page_token;
        return { chats, nextPageToken: data?.has_more && typeof next === 'string' ? next : undefined };
    }

    private async sendAuthorized(headers: ReturnType<typeof bearer>, recipient: Recipient, message: OutgoingMessage, check: () => void, signal?: AbortSignal) {
        let content: { text: string } | { file_key: string };
        if ('file' in message) {
            const { file } = message;
            const body = new FormData();
            body.set('file_type', 'stream');
            body.set('file_name', file.originalname);
            body.set('file', new Blob([Uint8Array.from(file.buffer)]), file.originalname);
            const result = await call(`${apiOrigin}/open-apis/im/v1/files`, 'file upload', { method: 'POST', headers, body, signal });
            const fileKey = result.data?.file_key;
            if (typeof fileKey !== 'string' || !fileKey) throw new FeishuError('Feishu did not return a file key', 502);
            content = { file_key: fileKey };
        } else {
            content = { text: message.text };
        }
        check();
        const result = await call(`${apiOrigin}/open-apis/im/v1/messages?receive_id_type=${recipient.type}`, 'message send', {
            method: 'POST',
            headers: { ...headers, 'Content-Type': 'application/json' },
            signal,
            body: JSON.stringify({
                receive_id: recipient.id,
                msg_type: 'file' in message ? 'file' : 'text',
                content: JSON.stringify(content),
            }),
        });
        return { messageId: result.data?.message_id };
    }
}

export class FeishuAccounts {
    private readonly services = new Map<string, FeishuUserService>();

    constructor(private readonly root: string) {}

    get(channelId: string) {
        let service = this.services.get(channelId);
        if (!service) {
            const directory = createHash('sha256').update(channelId).digest('hex');
            service = new FeishuUserService(new FeishuConfigStore(path.join(this.root, directory)));
            this.services.set(channelId, service);
        }
        return service;
    }

    remove(channelId: string) {
        this.get(channelId).clear();
        this.services.delete(channelId);
    }
}

export const feishuAccounts = new FeishuAccounts(path.join(homedir(), '.sbot', 'feishu', 'channels'));
export type FeishuChatAccount = NonNullable<ReturnType<FeishuUserService['bindChat']>>;

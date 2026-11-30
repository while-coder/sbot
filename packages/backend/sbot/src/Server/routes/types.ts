export interface RouteContext {
    settingsWithAgents: () => any;
    shutdown: () => Promise<void>;
}

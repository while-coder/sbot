import { ConfigFieldType, defineChannelPlugin, type INotifyService } from "channel.base";

class WebhookService implements INotifyService {
  readonly defaultTarget = "default";

  constructor(private readonly url: string) {}

  async sendTextToSession(_target: string, text: string): Promise<void> {
    const response = await fetch(this.url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ text }),
      redirect: "error",
      signal: AbortSignal.timeout(15000),
    }).catch((error: Error) => {
      throw new Error(error.name === "TimeoutError" ? "Webhook request timed out" : "Webhook request failed");
    });
    await response.body?.cancel();
    if (!response.ok) throw new Error(`Webhook HTTP ${response.status}`);
  }

  dispose(): void {}
}

export const webhookPlugin = defineChannelPlugin({
  mode: "notify",
  type: "webhook",
  label: "Webhook",
  configSchema: {
    url: { label: "Webhook URL", type: ConfigFieldType.Password, required: true, description: 'HTTP POST · application/json · {"text":"..."}' },
  },
  async init({ config }) {
    const url = config.url?.trim();
    return url ? new WebhookService(url) : undefined;
  },
});

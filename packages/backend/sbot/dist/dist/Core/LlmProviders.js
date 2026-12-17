"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.registerBuiltInLlmProviders = registerBuiltInLlmProviders;
const scorpio_llm_anthropic_1 = require("scorpio.llm.anthropic");
const scorpio_llm_gemini_1 = require("scorpio.llm.gemini");
const scorpio_llm_ollama_1 = require("scorpio.llm.ollama");
const scorpio_llm_openai_1 = require("scorpio.llm.openai");
let registered = false;
/** 在应用组合入口显式注册内置 LLM Provider。 */
function registerBuiltInLlmProviders() {
    if (registered)
        return;
    (0, scorpio_llm_openai_1.registerOpenAIProvider)();
    (0, scorpio_llm_anthropic_1.registerAnthropicProvider)();
    (0, scorpio_llm_gemini_1.registerGeminiProvider)();
    (0, scorpio_llm_ollama_1.registerOllamaProvider)();
    registered = true;
}

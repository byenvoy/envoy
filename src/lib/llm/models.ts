export interface ModelConfig {
  /** Which API to speak. Google, Mistral and Baseten all accept OpenAI-style requests. */
  provider: "anthropic" | "openai";
  label: string;
  /** Shown under the label when the model maker differs from the key provider (e.g. "via Baseten"). */
  sublabel?: string;
  logo: string;
  darkLogo?: string;
  /** Missing when we don't know the price; usage is then logged at $0. */
  costPer1kInput?: number;
  costPer1kOutput?: number;
  baseUrl?: string;
  envKey: string;
}

export const BASETEN_URL = "https://inference.baseten.co/v1";

/** Used when an organization has not picked a model. */
export const DEFAULT_MODEL = "claude-haiku-5-5";

/** The recommended models. Any other Baseten model also works; see getModelConfig. */
export const SUPPORTED_MODELS: Record<string, ModelConfig> = {
  "claude-haiku-5-5": {
    provider: "anthropic",
    label: "Claude Haiku",
    logo: "/logos/anthropic.svg",
    darkLogo: "/logos/Anthropic symbol - Ivory.svg",
    envKey: "ANTHROPIC_API_KEY",
    costPer1kInput: 0.0001,
    costPer1kOutput: 0.0005,
  },
  "claude-sonnet-5-6": {
    provider: "anthropic",
    label: "Claude Sonnet",
    logo: "/logos/anthropic.svg",
    darkLogo: "/logos/Anthropic symbol - Ivory.svg",
    envKey: "ANTHROPIC_API_KEY",
    costPer1kInput: 0.002,
    costPer1kOutput: 0.01,
  },
  "claude-opus-5-6": {
    provider: "anthropic",
    label: "Claude Opus",
    logo: "/logos/anthropic.svg",
    darkLogo: "/logos/Anthropic symbol - Ivory.svg",
    envKey: "ANTHROPIC_API_KEY",
    costPer1kInput: 0.004,
    costPer1kOutput: 0.02,
  },
  "gpt-6-sol": {
    provider: "openai",
    label: "GPT-6 Sol",
    logo: "/logos/openai.svg",
    darkLogo: "/logos/OpenAI-white-monoblossom.svg",
    baseUrl: "https://api.openai.com/v1",
    envKey: "OPENAI_API_KEY",
    costPer1kInput: 0.002,
    costPer1kOutput: 0.01,
  },
  "gpt-6-luna": {
    provider: "openai",
    label: "GPT-6 Luna",
    logo: "/logos/openai.svg",
    darkLogo: "/logos/OpenAI-white-monoblossom.svg",
    baseUrl: "https://api.openai.com/v1",
    envKey: "OPENAI_API_KEY",
    costPer1kInput: 0.0001,
    costPer1kOutput: 0.0005,
  },
  "gemini-3.8-flash": {
    provider: "openai",
    label: "Gemini 3.8 Flash",
    logo: "/logos/gemini-icon.png",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    envKey: "GOOGLE_AI_KEY",
    costPer1kInput: 0.00075,
    costPer1kOutput: 0.00375,
  },
  "gemini-3.5-flash-lite": {
    provider: "openai",
    label: "Gemini 3.5 Flash Lite",
    logo: "/logos/gemini-icon.png",
    baseUrl: "https://generativelanguage.googleapis.com/v1beta/openai/",
    envKey: "GOOGLE_AI_KEY",
    costPer1kInput: 0.0003,
    costPer1kOutput: 0.0025,
  },
  "mistral-large-latest": {
    provider: "openai",
    label: "Mistral Large",
    logo: "/logos/mistral.svg",
    baseUrl: "https://api.mistral.ai/v1",
    envKey: "MISTRAL_API_KEY",
    costPer1kInput: 0.0007,
    costPer1kOutput: 0.0021,
  },
  "mistral-small-latest": {
    provider: "openai",
    label: "Mistral Small",
    logo: "/logos/mistral.svg",
    baseUrl: "https://api.mistral.ai/v1",
    envKey: "MISTRAL_API_KEY",
    costPer1kInput: 0.00015,
    costPer1kOutput: 0.0006,
  },
  // Open-source models hosted on Baseten Model APIs (OpenAI-compatible).
  // IDs are Baseten's model slugs, passed verbatim as the `model` param.
  "zai-org/GLM-5.2": {
    provider: "openai",
    label: "GLM 5.2",
    sublabel: "via Baseten",
    logo: "/logos/zai.svg",
    baseUrl: BASETEN_URL,
    envKey: "BASETEN_API_KEY",
    costPer1kInput: 0.0014,
    costPer1kOutput: 0.0044,
  },
  "openai/gpt-oss-120b": {
    provider: "openai",
    label: "GPT-OSS 120B",
    sublabel: "via Baseten",
    logo: "/logos/openai.svg",
    darkLogo: "/logos/OpenAI-white-monoblossom.svg",
    baseUrl: BASETEN_URL,
    envKey: "BASETEN_API_KEY",
    costPer1kInput: 0.0001,
    costPer1kOutput: 0.0005,
  },
  "nvidia/NVIDIA-Nemotron-3-Ultra-550B-A55B": {
    provider: "openai",
    label: "Nemotron 3 Ultra",
    sublabel: "via Baseten",
    logo: "/logos/nvidia.svg",
    baseUrl: BASETEN_URL,
    envKey: "BASETEN_API_KEY",
    costPer1kInput: 0.0006,
    costPer1kOutput: 0.0024,
  },
};

/**
 * Settings for a model ID, or null if we can't call it. Baseten names models
 * "maker/model", which no other provider here does, so an unknown ID with a
 * slash is one of theirs.
 */
export function getModelConfig(id: string): ModelConfig | null {
  if (Object.hasOwn(SUPPORTED_MODELS, id)) return SUPPORTED_MODELS[id];
  if (!/^\w[\w.-]*\/\w[\w.-]*$/.test(id)) return null;
  return {
    provider: "openai",
    label: id.split("/")[1],
    sublabel: "via Baseten",
    logo: "",
    baseUrl: BASETEN_URL,
    envKey: "BASETEN_API_KEY",
  };
}

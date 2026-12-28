import { SUPPORTED_MODELS } from "./models";

/** Name of each provider an organization can add a key for. */
export const PROVIDER_LABELS: Record<string, string> = {
  ANTHROPIC_API_KEY: "Anthropic",
  OPENAI_API_KEY: "OpenAI",
  GOOGLE_AI_KEY: "Google",
  MISTRAL_API_KEY: "Mistral",
  BASETEN_API_KEY: "Baseten",
};

/** The recommended models, marking those the organization has a key for. */
export function getModelOptions(orgKeys: { has(providerKey: string): boolean }) {
  return Object.entries(SUPPORTED_MODELS).map(([id, config]) => ({
    id,
    label: config.label,
    sublabel: config.sublabel,
    logo: config.logo,
    darkLogo: config.darkLogo,
    available: orgKeys.has(config.envKey),
    providerKey: config.envKey,
    providerLabel: PROVIDER_LABELS[config.envKey],
  }));
}

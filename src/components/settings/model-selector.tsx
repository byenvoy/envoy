"use client";

import { useEffect, useState } from "react";
import Image from "next/image";

const BASETEN_KEY = "BASETEN_API_KEY";

interface ModelOption {
  id: string;
  label: string;
  sublabel?: string;
  logo: string;
  darkLogo?: string;
  available: boolean;
  providerKey: string;
  providerLabel: string;
}

export function ModelSelector({
  currentModel,
  models,
  onAvailabilityChange,
}: {
  currentModel: string | null;
  models: ModelOption[];
  onAvailabilityChange?: (hasAvailableModel: boolean) => void;
}) {
  const [selected, setSelected] = useState(currentModel);
  const [saving, setSaving] = useState(false);
  const [pendingModel, setPendingModel] = useState<ModelOption | null>(null);
  const [apiKey, setApiKey] = useState("");
  const [savingKey, setSavingKey] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [availableKeys, setAvailableKeys] = useState<Set<string>>(
    () => {
      const keys = new Set(models.filter((m) => m.available).map((m) => m.providerKey));
      return keys;
    }
  );

  // Undefined until loaded, null if Baseten couldn't be reached
  const [moreModels, setMoreModels] = useState<string[] | null>();
  const [modelError, setModelError] = useState<string | null>(null);
  const [pausedTopics, setPausedTopics] = useState(0);

  const hasBasetenKey = availableKeys.has(BASETEN_KEY);
  useEffect(() => {
    if (!hasBasetenKey) return;
    let ignore = false;
    fetch("/api/settings/model/baseten")
      .then(async (res) => {
        const models = res.ok ? ((await res.json()).models as string[]) : null;
        if (!ignore) setMoreModels(models);
      })
      .catch(() => {
        if (!ignore) setMoreModels(null);
      });
    return () => {
      ignore = true;
    };
  }, [hasBasetenKey]);

  async function switchModel(modelId: string) {
    setSaving(true);
    setModelError(null);
    setPausedTopics(0);
    try {
      const res = await fetch("/api/settings/model", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ model: modelId }),
      });
      const data = await res.json();
      if (!res.ok) throw new Error(data.error);
      setSelected(modelId);
      setPausedTopics(data.paused_topics ?? 0);
    } catch (err) {
      setModelError(
        (err instanceof Error && err.message) || "Couldn't switch model. Try again."
      );
    } finally {
      setSaving(false);
    }
  }

  function handleSelect(modelId: string) {
    if (saving || savingKey) return;
    const model = models.find((m) => m.id === modelId);
    if (!model) return;

    if (model.available || availableKeys.has(model.providerKey)) {
      setPendingModel(null);
      setApiKey("");
      setError(null);
      switchModel(modelId);
    } else {
      setPendingModel(model);
      setApiKey("");
      setError(null);
    }
  }

  async function handleSaveKeyAndSwitch() {
    if (!pendingModel || !apiKey.trim()) return;
    setSavingKey(true);
    setError(null);

    try {
      const keyRes = await fetch("/api/settings/api-keys", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          provider_key: pendingModel.providerKey,
          api_key: apiKey,
        }),
      });

      if (!keyRes.ok) {
        const data = await keyRes.json();
        throw new Error(data.error ?? "Failed to save API key");
      }

      const newKeys = new Set([...availableKeys, pendingModel.providerKey]);
      setAvailableKeys(newKeys);

      await switchModel(pendingModel.id);
      setPendingModel(null);
      setApiKey("");
      onAvailabilityChange?.(true);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Something went wrong");
    } finally {
      setSavingKey(false);
    }
  }

  function handleCancel() {
    setPendingModel(null);
    setApiKey("");
    setError(null);
  }

  const activeId = pendingModel ? pendingModel.id : selected;
  // The current model, when it isn't one of the recommended ones
  const otherModel = selected && !models.some((m) => m.id === selected) ? selected : "";

  return (
    <div>
      <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
        {models.map((m) => {
          const isActive = m.id === activeId;
          const isAvailable = m.available || availableKeys.has(m.providerKey);

          return (
            <button
              key={m.id}
              type="button"
              onClick={() => handleSelect(m.id)}
              disabled={saving || savingKey}
              className={`flex items-center gap-3 rounded-lg border px-3 py-3 text-left text-sm transition-colors ${
                isActive
                  ? "border-primary bg-surface ring-1 ring-primary"
                  : "border-border bg-surface-alt hover:border-primary hover:bg-surface"
              } ${(saving || savingKey) ? "cursor-not-allowed opacity-50" : ""}`}
            >
              <Image
                src={m.logo}
                alt=""
                width={20}
                height={20}
                className={`shrink-0 ${m.darkLogo ? "dark:hidden" : ""}`}
              />
              {m.darkLogo && (
                <Image
                  src={m.darkLogo}
                  alt=""
                  width={20}
                  height={20}
                  className="hidden shrink-0 dark:block"
                />
              )}
              <div className="min-w-0 flex-1">
                <span className={`block truncate font-medium ${
                  isActive
                    ? "text-text-primary"
                    : "text-text-secondary"
                }`}>
                  {m.label}{" "}
                  {m.sublabel && (
                    <span className="ml-1.5 text-xs font-normal text-text-secondary">
                      {m.sublabel}
                    </span>
                  )}
                </span>
              </div>
              {isActive && (
                <div className="shrink-0">
                  <div className="h-2 w-2 rounded-full bg-primary" />
                </div>
              )}
            </button>
          );
        })}
      </div>

      {hasBasetenKey && (
        <div className="mt-4">
          <label
            htmlFor="baseten-model"
            className="mb-1 block text-sm font-medium text-text-primary"
          >
            More models on Baseten
          </label>
          <select
            id="baseten-model"
            value={otherModel}
            onChange={(e) => {
              setPendingModel(null);
              void switchModel(e.target.value);
            }}
            disabled={saving || savingKey || !moreModels?.length}
            className="w-full rounded-lg border border-border bg-surface px-3 py-2 text-sm text-text-primary focus:border-primary focus:outline-none disabled:opacity-50"
          >
            <option value="" disabled>
              {moreModels === undefined
                ? "Loading models..."
                : moreModels === null
                  ? "Couldn't load models from Baseten"
                  : moreModels.length === 0
                    ? "No other models"
                    : "Choose a model"}
            </option>
            {otherModel && !moreModels?.includes(otherModel) && (
              <option value={otherModel}>{otherModel}</option>
            )}
            {moreModels?.map((id) => (
              <option key={id} value={id}>
                {id}
              </option>
            ))}
          </select>
          <p className="mt-1 text-xs text-text-secondary">
            Envoy tests a model from this list before switching to it, which can take a minute.
          </p>
        </div>
      )}

      <div aria-live="polite">
        {saving && <p className="mt-3 text-xs text-text-secondary">Switching model...</p>}
        {modelError && <p className="mt-3 text-xs text-error">{modelError}</p>}
        {pausedTopics > 0 && (
          <p className="mt-3 text-xs text-text-secondary">
            {pausedTopics === 1 ? "1 autopilot topic is" : `${pausedTopics} autopilot topics are`}{" "}
            calibrating again, because results from the old model don&apos;t carry over. Replies
            will wait for your review.
          </p>
        )}
      </div>

      <div
        className="transition-all duration-300 ease-in-out"
        style={{ marginTop: pendingModel ? "1rem" : "0" }}
      >
        <div
          className="overflow-hidden transition-all duration-300 ease-in-out"
          style={{ maxHeight: pendingModel ? "15rem" : "0", opacity: pendingModel ? 1 : 0 }}
        >
          <div className="rounded-lg border border-border bg-surface p-4">
            <p className="mb-3 font-display text-sm font-medium text-text-primary">
              {pendingModel?.providerLabel ?? ""} API key required
            </p>
            <p className="mb-3 text-xs text-text-secondary">
              Add your API key to use {pendingModel?.label ?? "this model"}. Your key is encrypted and stored securely.
            </p>
            <div className="flex gap-2">
              <input
                type="password"
                value={apiKey}
                onChange={(e) => setApiKey(e.target.value)}
                placeholder={pendingModel ? `Paste your ${pendingModel.providerLabel} API key` : ""}
                className="flex-1 rounded-lg border border-border bg-surface-alt px-3 py-2 text-sm text-text-primary placeholder:text-text-secondary focus:border-primary focus:outline-none"
              />
              <button
                type="button"
                onClick={handleSaveKeyAndSwitch}
                disabled={savingKey || !apiKey.trim()}
                className="rounded-lg bg-primary px-4 py-2 font-display text-sm font-medium text-white transition-colors hover:bg-primary-dark disabled:opacity-50"
              >
                {savingKey ? "Saving..." : "Save"}
              </button>
            </div>
            {error && (
              <p className="mt-2 text-xs text-error">
                {error}
              </p>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

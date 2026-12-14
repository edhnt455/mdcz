import { mappingFields } from "@mdcz/shared/config";
import { toErrorMessage } from "@mdcz/shared/error";
import type { StageNamesResponse } from "@mdcz/shared/toolTypes";
import { Button, Input } from "@mdcz/ui";
import { useT } from "@mdcz/views/i18n";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";
import { toast } from "sonner";
import { api } from "../../client";
import { queryKeys } from "../../lib/queryKeys";
import { ErrorBanner } from "../../routeCommon";

const fields = ["actors", ...mappingFields] as const;
type Field = (typeof fields)[number];

export function NameMappings() {
  const t = useT();
  const text = t.tools.nameMappings;
  const [field, setField] = useState<Field>("actors");
  const [name, setName] = useState("");
  const [aliases, setAliases] = useState("");
  const client = useQueryClient();
  const config = useQuery({ queryKey: queryKeys.config.current, queryFn: () => api.config.read() });
  const names = useQuery({
    queryKey: ["library-names"],
    queryFn: async () => (await api.tools.execute({ toolId: "name-mappings" })).data as Record<Field, string[]>,
  });
  const stageKey = ["stage-names"];
  const stage = async (action: "status" | "check" | "cancel") =>
    (await api.tools.execute({ toolId: "name-mappings", stage: action })).data as StageNamesResponse;
  const checks = useQuery({
    queryKey: stageKey,
    queryFn: () => stage("status"),
    enabled: field === "actors",
    refetchInterval: (q) => (q.state.data?.run.running ? 2000 : false),
  });
  const trigger = useMutation({ mutationFn: stage, onSuccess: (data) => client.setQueryData(stageKey, data) });
  const lookup = useMutation({
    mutationFn: async () => (await api.tools.execute({ toolId: "name-mappings", actor: name.trim() })).data as string[],
    onSuccess: (values) => {
      if (!values.length) toast.info(text.none);
      else
        setAliases((current) =>
          [
            ...new Set(
              [...current.split(/[,，]/u), ...values].map((s) => s.trim()).filter((v) => v && v !== name.trim()),
            ),
          ].join(", "),
        );
    },
  });
  const save = useMutation({
    mutationFn: async (remove?: string) => {
      const current = config.data;
      if (!current) throw new Error(t.common.loading);
      const key = remove ?? name.trim();
      const values = [
        ...new Set(
          aliases
            .split(/[,，]/u)
            .map((s) => s.trim())
            .filter(Boolean),
        ),
      ];
      if (field === "actors") {
        const actorAliases = Object.fromEntries(
          Object.entries(current.personSync.actorAliases).filter(([k]) => k !== key),
        );
        if (!remove) Object.defineProperty(actorAliases, key, { value: values, enumerable: true });
        return await api.config.update({ personSync: { actorAliases } });
      }
      const nameMappings = current.nameMappings.filter((rule) => rule.field !== field || rule.name !== key);
      if (!remove) nameMappings.push({ field, name: key, aliases: values });
      return await api.config.update({ nameMappings });
    },
    onSuccess: (next) => {
      client.setQueryData(queryKeys.config.current, next);
      setName("");
      setAliases("");
      toast.success(text.saved);
    },
  });
  if (config.isPending) return <p role="status">{t.common.loading}</p>;
  if (config.error) return <ErrorBanner>{toErrorMessage(config.error)}</ErrorBanner>;
  const rules =
    field === "actors"
      ? Object.entries(config.data.personSync.actorAliases).map(([name, aliases]) => ({ name, aliases }))
      : config.data.nameMappings.filter((rule) => rule.field === field);
  const busy = save.isPending || lookup.isPending;
  const error = save.error ?? lookup.error ?? names.error ?? trigger.error ?? checks.error;
  return (
    <div className="space-y-4">
      <fieldset disabled={busy} className="grid gap-3 sm:grid-cols-2">
        <label>
          {text.field}
          <select
            className="block w-full rounded-md bg-surface-raised p-2"
            value={field}
            onChange={(e) => {
              setField(e.target.value as Field);
              setName("");
              setAliases("");
              save.reset();
              lookup.reset();
            }}
          >
            {fields.map((key) => (
              <option key={key} value={key}>
                {text[key]}
              </option>
            ))}
          </select>
        </label>
        <label htmlFor="mapping-name">
          {text.name}
          <Input id="mapping-name" value={name} list="known-names" onChange={(e) => setName(e.target.value)} />
        </label>
        <datalist id="known-names">
          {names.data?.[field].map((value) => (
            <option key={value} value={value} />
          ))}
        </datalist>
        <label htmlFor="mapping-aliases" className="sm:col-span-2">
          {text.aliases}
          <Input id="mapping-aliases" value={aliases} onChange={(e) => setAliases(e.target.value)} />
        </label>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button
            disabled={!name.trim() || (field === "actors" && !aliases.trim())}
            onClick={() => save.mutate(undefined)}
          >
            {busy ? t.common.loading : text.save}
          </Button>
          {field === "actors" && (
            <Button variant="outline" disabled={!name.trim()} onClick={() => lookup.mutate()}>
              {text.lookup}
            </Button>
          )}
        </div>
      </fieldset>
      {error && <ErrorBanner>{toErrorMessage(error)}</ErrorBanner>}
      {field === "actors" && checks.data && (
        <section className="space-y-2 rounded-lg border p-3 text-sm">
          <p className="text-muted-foreground">{text.hint}</p>
          <Button
            variant="outline"
            disabled={trigger.isPending}
            onClick={() => trigger.mutate(checks.data.run.running ? "cancel" : "check")}
          >
            {checks.data.run.running ? text.cancel : text.check}
          </Button>
          <span className="ml-3">
            {checks.data.checked} / {checks.data.total} · {text.failed} {checks.data.run.failed}
          </span>
          {checks.data.run.error && <p role="alert">{checks.data.run.error}</p>}
          {checks.data.splits.map((group) => (
            <button
              key={group[0]}
              className="block text-left underline"
              type="button"
              onClick={() => {
                setName(group[0]);
                setAliases(group.slice(1).join(", "));
              }}
            >
              {group.join(" · ")}
            </button>
          ))}
        </section>
      )}
      {!rules.length && <p className="text-muted-foreground">{text.empty}</p>}
      {rules.map((rule) => (
        <div key={rule.name} className="flex items-center gap-3 border-t py-2">
          <button
            className="flex-1 text-left"
            type="button"
            disabled={busy}
            onClick={() => {
              setName(rule.name);
              setAliases(rule.aliases.join(", "));
            }}
          >
            <strong>{rule.name}</strong> <span className="text-muted-foreground">{rule.aliases.join(" · ")}</span>
          </button>
          <Button disabled={busy} variant="ghost" onClick={() => save.mutate(rule.name)}>
            {text.remove}
          </Button>
        </div>
      ))}
    </div>
  );
}

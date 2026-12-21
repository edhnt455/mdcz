import { type ReactNode, useId } from "react";
import { ConfigFieldLayoutProvider } from "../config-form/FieldRenderer";

export function SettingTopic({
  title,
  description,
  children,
}: {
  title: string;
  description?: string;
  children: ReactNode;
}) {
  const id = useId();
  return (
    <fieldset
      aria-labelledby={id}
      className="grid min-w-0 gap-x-6 gap-y-2 border-b border-border/40 pb-5 last:border-0 last:pb-0 md:grid-cols-[8rem_minmax(0,1fr)] not-has-[[data-field-name]]:hidden"
    >
      <div className="min-w-0 pt-1">
        <h3 id={id} className="text-sm font-semibold tracking-tight text-foreground">
          {title}
        </h3>
      </div>
      <div className="min-w-0">
        {description && <p className="mb-3 text-xs leading-relaxed text-muted-foreground">{description}</p>}
        <div className="space-y-4">{children}</div>
      </div>
    </fieldset>
  );
}

export function SettingValues({ children }: { children: ReactNode }) {
  return (
    <div className="grid min-w-0 items-start gap-4 not-has-[[data-field-name]]:hidden sm:grid-cols-2">
      <ConfigFieldLayoutProvider layout="vertical">{children}</ConfigFieldLayoutProvider>
    </div>
  );
}

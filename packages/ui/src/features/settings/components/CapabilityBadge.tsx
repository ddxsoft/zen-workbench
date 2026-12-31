import { CheckCircle2, Lock } from 'lucide-react';

export interface CapabilityBadgeProps {
  enabled: boolean;
  flagName?: string;
  liveLabel?: string;
  gatedLabel?: string;
}

export function CapabilityBadge({
  enabled,
  flagName,
  liveLabel = 'Live',
  gatedLabel = 'Engine-gated',
}: CapabilityBadgeProps) {
  if (enabled) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-emerald-100 px-2 py-0.5 text-[10px] font-medium text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
        <CheckCircle2 className="h-3 w-3" aria-hidden="true" />
        <span>{liveLabel}</span>
      </span>
    );
  }
  return (
    <span
      title={flagName ? `Requires engine capability flag: ${flagName}` : undefined}
      className="inline-flex items-center gap-1 rounded-full bg-amber-100 px-2 py-0.5 text-[10px] font-medium text-amber-900 dark:bg-amber-950/60 dark:text-amber-300"
    >
      <Lock className="h-3 w-3" aria-hidden="true" />
      <span>{flagName ? `${gatedLabel}: ${flagName}` : gatedLabel}</span>
    </span>
  );
}

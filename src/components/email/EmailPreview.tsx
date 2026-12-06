import { useMemo, useState } from "react";
import { Monitor, Smartphone } from "lucide-react";
import { useSenderSettings } from "@/hooks/use-sender-settings";
import { cn } from "@/lib/utils";
// Same code the send-email function runs, so the preview is what recipients get.
import { applyMergeTags, contentToHtml, renderCampaignHtml } from "../../../supabase/functions/_shared/email";

interface EmailPreviewProps {
  subject: string;
  /** Campaign content: plain text or HTML, exactly as stored. */
  content: string;
  className?: string;
  /** Height of the frame in px. */
  height?: number;
}

const SAMPLE_RECIPIENT = { name: "Alex Morgan", email: "alex@example.com" };

export function EmailPreview({ subject, content, className, height = 560 }: EmailPreviewProps) {
  const { data: settings } = useSenderSettings();
  const [device, setDevice] = useState<"desktop" | "mobile">("desktop");

  const srcDoc = useMemo(() => {
    const html = renderCampaignHtml({
      bodyHtml: applyMergeTags(contentToHtml(content), SAMPLE_RECIPIENT),
      unsubscribeUrl: "#unsubscribe",
      logoUrl: `${window.location.origin}/email-logo.png`,
      subject,
      senderName: settings?.sender_name,
      postalAddress: settings?.postal_address,
    });
    // Links open in a new tab instead of navigating the preview frame.
    return html.replace("<head>", '<head><base target="_blank">');
  }, [content, subject, settings?.sender_name, settings?.postal_address]);

  return (
    <div className={cn("rounded-xl border border-border bg-muted/40 overflow-hidden", className)}>
      <div className="flex items-center justify-between gap-3 border-b border-border bg-card px-4 py-2.5">
        <div className="min-w-0 text-sm">
          <p className="truncate font-medium text-foreground">{subject.trim() || "(no subject)"}</p>
          <p className="truncate text-xs text-muted-foreground">
            From {settings?.sender_name?.trim() || "Boltfy"} · merge tags shown for “{SAMPLE_RECIPIENT.name}”
          </p>
        </div>
        <div className="flex shrink-0 rounded-lg border border-border p-0.5" role="group" aria-label="Preview width">
          {(
            [
              ["desktop", Monitor, "Desktop width"],
              ["mobile", Smartphone, "Mobile width"],
            ] as const
          ).map(([value, Icon, label]) => (
            <button
              key={value}
              type="button"
              aria-label={label}
              aria-pressed={device === value}
              onClick={() => setDevice(value)}
              className={cn(
                "rounded-md p-1.5 transition-colors",
                device === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
              )}
            >
              <Icon className="h-4 w-4" />
            </button>
          ))}
        </div>
      </div>
      <div className="flex justify-center p-3">
        <iframe
          title="Email preview"
          // No scripts, no same-origin access: the content is rendered, never run.
          sandbox="allow-popups allow-popups-to-escape-sandbox"
          srcDoc={srcDoc}
          style={{ height }}
          className={cn(
            "w-full rounded-lg bg-white shadow-sm transition-[max-width] duration-300",
            device === "mobile" ? "max-w-[375px]" : "max-w-[680px]",
          )}
        />
      </div>
    </div>
  );
}

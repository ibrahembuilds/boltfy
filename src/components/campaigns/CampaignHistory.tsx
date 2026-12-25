import { format } from "date-fns";
import {
  AlertTriangle,
  CalendarX,
  CheckCircle,
  Clock,
  Copy,
  FileText,
  Loader2,
  Mail,
  Pencil,
  Play,
  RotateCw,
  Trash2,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Progress } from "@/components/ui/progress";
import type { Database, Tables } from "@/integrations/supabase/types";
import type { SendProgress } from "@/lib/campaigns";
import { cn } from "@/lib/utils";

/** Everything but the content, which can be 100 KB per campaign. */
export type CampaignSummary = Omit<Tables<"campaigns">, "content" | "user_id" | "open_rate" | "updated_at">;
export type CampaignStats = Database["public"]["Functions"]["get_campaign_stats"]["Returns"][number];

const statusConfig: Record<string, { icon: typeof FileText; color: string; label: string }> = {
  draft: { icon: FileText, color: "bg-muted text-muted-foreground", label: "Draft" },
  scheduled: { icon: Clock, color: "bg-warning/10 text-warning", label: "Scheduled" },
  sending: { icon: Loader2, color: "bg-primary/10 text-primary", label: "Sending" },
  sent: { icon: CheckCircle, color: "bg-success/10 text-success", label: "Sent" },
  failed: { icon: AlertTriangle, color: "bg-destructive/10 text-destructive", label: "Stopped" },
};

const percent = (part: number, whole: number) => (whole > 0 ? ` (${Math.round((part / whole) * 100)}%)` : "");

interface Props {
  campaigns: CampaignSummary[];
  stats: Map<string, CampaignStats>;
  loading: boolean;
  hasMore: boolean;
  onLoadMore: () => void;
  /** The campaign this tab is sending right now. */
  active: { id: string; progress: SendProgress | null } | null;
  schedulerReady: boolean;
  onEdit: (c: CampaignSummary) => void;
  onDuplicate: (c: CampaignSummary) => void;
  onContinue: (c: CampaignSummary) => void;
  onUnschedule: (c: CampaignSummary) => void;
  onDelete: (c: CampaignSummary) => void;
}

export function CampaignHistory(p: Props) {
  if (p.loading) {
    return (
      <div className="flex items-center justify-center py-16">
        <Loader2 className="h-8 w-8 animate-spin text-primary" />
      </div>
    );
  }
  if (p.campaigns.length === 0) {
    return (
      <Card>
        <CardContent className="flex flex-col items-center justify-center py-16">
          <div className="rounded-full bg-accent p-4 mb-4">
            <Mail className="h-8 w-8 text-accent-foreground" />
          </div>
          <h3 className="text-lg font-semibold text-foreground mb-2">No campaigns yet</h3>
          <p className="text-muted-foreground text-center max-w-sm">Create your first campaign to start reaching your subscribers.</p>
        </CardContent>
      </Card>
    );
  }

  const anyOpens = [...p.stats.values()].some((s) => s.opened > 0);
  return (
    <>
      {p.campaigns.map((campaign, index) => (
        <Row key={campaign.id} campaign={campaign} index={index} {...p} />
      ))}
      {anyOpens && (
        <p className="text-xs text-muted-foreground">
          Opens are an estimate: some mail apps load images by themselves, others block them. Clicks are the better signal.
        </p>
      )}
      {p.hasMore && (
        <div className="flex justify-center">
          <Button variant="outline" onClick={p.onLoadMore}>
            Show older campaigns
          </Button>
        </div>
      )}
    </>
  );
}

function Row({ campaign, index, stats, active, schedulerReady, ...on }: Props & { campaign: CampaignSummary; index: number }) {
  const config = statusConfig[campaign.status] || statusConfig.draft;
  const StatusIcon = config.icon;
  const s = stats.get(campaign.id);
  const sent = s?.sent ?? campaign.recipients_count ?? 0;
  const failed = s?.failed ?? campaign.failed_count ?? 0;
  const remaining = s?.remaining ?? 0;
  const isActive = active?.id === campaign.id;
  const progress = isActive && active.progress ? active.progress : s ? { done: s.total - s.remaining, total: s.total } : null;
  const unfinished = remaining > 0 && (campaign.status === "sending" || campaign.status === "failed");
  // Nobody has it yet: it can simply be edited and sent.
  const editable = campaign.status === "draft" || (campaign.status === "failed" && sent === 0);

  return (
    <Card className="animate-slide-up" style={{ animationDelay: `${Math.min(index, 8) * 60}ms` }}>
      <CardContent className="p-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-4 min-w-0">
            <div className={cn("p-3 rounded-xl shrink-0", config.color)}>
              <StatusIcon className={cn("h-5 w-5", campaign.status === "sending" && isActive && "animate-spin")} />
            </div>
            <div className="min-w-0">
              <h3 className="font-semibold text-foreground truncate">{campaign.subject}</h3>
              <div className="flex flex-wrap items-center gap-x-3 mt-1 text-sm text-muted-foreground">
                {campaign.status === "draft" && <span>Not sent yet</span>}
                {campaign.status === "scheduled" && campaign.scheduled_for && (
                  <span>Goes out {format(new Date(campaign.scheduled_for), "EEE, MMM d, yyyy 'at' HH:mm")}</span>
                )}
                {campaign.status !== "draft" && campaign.status !== "scheduled" && <span>{sent.toLocaleString()} sent</span>}
                {s && s.delivered > 0 && (
                  <span>
                    {s.delivered.toLocaleString()} delivered{percent(s.delivered, s.sent)}
                  </span>
                )}
                {s && s.opened > 0 && (
                  <span>
                    {s.opened.toLocaleString()} opened{percent(s.opened, s.sent)}
                  </span>
                )}
                {s && s.clicked > 0 && (
                  <span>
                    {s.clicked.toLocaleString()} clicked{percent(s.clicked, s.sent)}
                  </span>
                )}
                {s && s.bounced > 0 && <span className="text-destructive">{s.bounced.toLocaleString()} bounced</span>}
                {s && s.complained > 0 && <span className="text-destructive">{s.complained.toLocaleString()} marked as spam</span>}
                {failed > 0 && <span className="text-destructive">{failed.toLocaleString()} failed</span>}
                {unfinished && <span className="font-medium text-foreground">{remaining.toLocaleString()} still to go</span>}
              </div>
              {campaign.status === "sending" && progress && (
                <Progress
                  className="mt-2 h-1.5 w-full max-w-xs"
                  value={progress.total ? (progress.done / progress.total) * 100 : 0}
                  aria-label={`${progress.done} of ${progress.total} handled`}
                />
              )}
              {campaign.last_error && <p className="text-xs text-destructive mt-1 break-words">{campaign.last_error}</p>}
              {campaign.status === "sending" && !isActive && (
                <p className="text-xs text-muted-foreground mt-1">
                  {schedulerReady ? "The server is working on it. You can close this page." : "Not finished. Press Continue if nothing moves."}
                </p>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3 sm:text-right">
            <div>
              <Badge variant="outline" className={config.color}>
                {config.label}
              </Badge>
              <p className="text-sm text-muted-foreground mt-1 whitespace-nowrap">
                {format(new Date(campaign.sent_at ?? campaign.created_at), "MMM d, yyyy")}
              </p>
            </div>
            <div className="flex gap-1">
              {editable && (
                <Button variant="outline" size="sm" className="gap-2" onClick={() => on.onEdit(campaign)}>
                  {campaign.status === "failed" ? <RotateCw className="h-4 w-4" /> : <Pencil className="h-4 w-4" />}
                  {campaign.status === "failed" ? "Retry" : "Edit"}
                </Button>
              )}
              {!editable && unfinished && (
                <Button variant="outline" size="sm" className="gap-2" disabled={!!active} onClick={() => on.onContinue(campaign)}>
                  {isActive ? <Loader2 className="h-4 w-4 animate-spin" /> : <Play className="h-4 w-4" />}
                  {isActive ? "Sending" : "Continue"}
                </Button>
              )}
              {campaign.status === "scheduled" && (
                <Button variant="outline" size="sm" className="gap-2" onClick={() => on.onUnschedule(campaign)}>
                  <CalendarX className="h-4 w-4" />
                  Cancel schedule
                </Button>
              )}
              {!editable && campaign.status !== "scheduled" && (
                <Button variant="ghost" size="icon" aria-label={`Use “${campaign.subject}” for a new campaign`} title="Duplicate" onClick={() => on.onDuplicate(campaign)}>
                  <Copy className="h-4 w-4 text-muted-foreground" />
                </Button>
              )}
              {editable && (
                <Button variant="ghost" size="icon" aria-label={`Delete “${campaign.subject}”`} title="Delete" onClick={() => on.onDelete(campaign)}>
                  <Trash2 className="h-4 w-4 text-muted-foreground" />
                </Button>
              )}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

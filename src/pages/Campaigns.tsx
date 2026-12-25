import { useState, useEffect, useCallback, useRef } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Layout } from "@/components/layout/Layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { CampaignHistory, type CampaignStats, type CampaignSummary } from "@/components/campaigns/CampaignHistory";
import { ScheduleDialog } from "@/components/campaigns/ScheduleDialog";
import { EmailPreview } from "@/components/email/EmailPreview";
import { Progress } from "@/components/ui/progress";
import { parseBlocks, renderBlocksToHtml } from "@/lib/emailBlocks";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { useAuth } from "@/contexts/AuthContext";
import { emailService } from "@/lib/email";
import { sendUntilDone, type SendProgress } from "@/lib/campaigns";
import { CalendarClock, Clock, Eye, FlaskConical, LayoutTemplate, Loader2, Mail, PenLine, Send } from "lucide-react";
import { cn } from "@/lib/utils";
import { format } from "date-fns";

type TemplateSummary = Pick<Tables<"email_templates">, "id" | "name" | "subject" | "content" | "updated_at">;

const MERGE_TAGS = ["{{first_name}}", "{{name}}", "{{email}}"] as const;

const PAGE = 50;
const SUMMARY_COLUMNS =
  "id, subject, template_id, status, recipients_count, failed_count, last_error, sent_at, scheduled_for, created_at";

export default function Campaigns() {
  const { toast } = useToast();
  const { user } = useAuth();
  const [tab, setTab] = useState("compose");
  const [campaigns, setCampaigns] = useState<CampaignSummary[]>([]);
  const [stats, setStats] = useState<Map<string, CampaignStats>>(new Map());
  const [limit, setLimit] = useState(PAGE);
  const [hasMore, setHasMore] = useState(false);
  const [schedulerReady, setSchedulerReady] = useState(false);
  const [activeCount, setActiveCount] = useState(0);
  const [isLoading, setIsLoading] = useState(true);

  // The campaign being composed. `editingId` is set once it exists in the
  // database (a saved draft, or a failed send being retried) so retrying
  // never creates a second row.
  const [editingId, setEditingId] = useState<string | null>(null);
  const [subject, setSubject] = useState("");
  const [content, setContent] = useState("");
  const [templateId, setTemplateId] = useState<string | null>(null);
  const [view, setView] = useState<"edit" | "preview">("edit");
  const contentRef = useRef<HTMLTextAreaElement>(null);

  const [searchParams, setSearchParams] = useSearchParams();
  const [templates, setTemplates] = useState<TemplateSummary[] | null>(null);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [pendingTemplate, setPendingTemplate] = useState<TemplateSummary | null>(null);

  const [isSaving, setIsSaving] = useState(false);
  const [isTesting, setIsTesting] = useState(false);
  /** The campaign this tab is sending. */
  const [active, setActive] = useState<{ id: string; progress: SendProgress | null } | null>(null);
  const isSending = active !== null;
  const [confirmSend, setConfirmSend] = useState(false);
  const [scheduleOpen, setScheduleOpen] = useState(false);
  const [toContinue, setToContinue] = useState<CampaignSummary | null>(null);
  const [campaignToDelete, setCampaignToDelete] = useState<CampaignSummary | null>(null);

  const fetchData = useCallback(async () => {
    if (!user) return;
    try {
      const [campaignsRes, activeRes, statsRes, schedulerRes] = await Promise.all([
        supabase
          .from("campaigns")
          .select(SUMMARY_COLUMNS)
          .eq("user_id", user.id)
          .order("created_at", { ascending: false })
          .range(0, limit), // one more than shown: is there an older one?
        supabase
          .from("subscribers")
          .select("id", { count: "exact", head: true })
          .eq("user_id", user.id)
          .eq("status", "active"),
        supabase.rpc("get_campaign_stats"),
        supabase.rpc("scheduler_ready"),
      ]);

      if (campaignsRes.error) throw campaignsRes.error;
      if (activeRes.error) throw activeRes.error;

      const list = campaignsRes.data ?? [];
      setCampaigns(list.slice(0, limit));
      setHasMore(list.length > limit);
      setActiveCount(activeRes.count ?? 0);
      // Extras: the page works without them (server not updated yet).
      setStats(new Map((statsRes.data ?? []).map((s) => [s.campaign_id, s])));
      setSchedulerReady(schedulerRes.data === true);
    } catch (error) {
      console.error("Error fetching data:", error);
      toast({
        title: "Error loading data",
        description: "Could not load campaigns. Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsLoading(false);
    }
  }, [user, limit, toast]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Follow campaigns that something else is sending (cron job, another tab).
  const waiting = campaigns.some((c) => c.status === "sending" || c.status === "scheduled");
  useEffect(() => {
    if (!waiting || isSending) return;
    const timer = setInterval(fetchData, 15_000);
    return () => clearInterval(timer);
  }, [waiting, isSending, fetchData]);

  useEffect(() => {
    if (!isSending) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [isSending]);

  const resetComposer = () => {
    setEditingId(null);
    setSubject("");
    setContent("");
    setTemplateId(null);
    setView("edit");
  };

  const loadIntoComposer = async (campaign: CampaignSummary, asCopy: boolean) => {
    const { data, error } = await supabase.from("campaigns").select("content").eq("id", campaign.id).single();
    if (error) {
      toast({ title: "Could not open the campaign", description: error.message, variant: "destructive" });
      return;
    }
    setEditingId(asCopy ? null : campaign.id);
    setSubject(campaign.subject);
    setContent(data.content ?? "");
    setTemplateId(campaign.template_id);
    setView("edit");
    setTab("compose");
  };

  const fetchTemplates = useCallback(async (): Promise<TemplateSummary[]> => {
    if (!user) return [];
    const { data, error } = await supabase
      .from("email_templates")
      .select("id, name, subject, content, updated_at")
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false });
    if (error) {
      toast({ title: "Could not load templates", description: "Please try again.", variant: "destructive" });
      return [];
    }
    setTemplates(data ?? []);
    return data ?? [];
  }, [user, toast]);

  const applyTemplate = useCallback(
    (template: TemplateSummary) => {
      const html = renderBlocksToHtml(parseBlocks(template.content));
      if (!html) {
        toast({
          title: "That template is empty",
          description: "Open it in Templates and add some content first.",
          variant: "destructive",
        });
        return;
      }
      setContent(html);
      setSubject((prev) => (prev.trim() ? prev : template.subject ?? ""));
      setTemplateId(template.id);
      setView("preview");
      setTab("compose");
      setPickerOpen(false);
      setPendingTemplate(null);
      toast({ title: `Started from “${template.name}”`, description: "Check the preview, then send a test to yourself." });
    },
    [toast],
  );

  /** Ask before replacing content the user already wrote. */
  const chooseTemplate = (template: TemplateSummary) => {
    if (content.trim()) {
      setPickerOpen(false);
      setPendingTemplate(template);
    } else {
      applyTemplate(template);
    }
  };

  const openPicker = () => {
    setPickerOpen(true);
    if (templates === null) fetchTemplates();
  };

  // /campaigns?template=<id> (from the Templates page) starts a new campaign from that template.
  useEffect(() => {
    const id = searchParams.get("template");
    if (!id || !user) return;
    setSearchParams({}, { replace: true });
    (async () => {
      const list = await fetchTemplates();
      const template = list.find((t) => t.id === id);
      if (template) {
        setEditingId(null);
        setSubject("");
        applyTemplate(template);
      } else {
        toast({ title: "Template not found", variant: "destructive" });
      }
    })();
  }, [searchParams, setSearchParams, user, fetchTemplates, applyTemplate, toast]);

  const insertMergeTag = (tag: string) => {
    const el = contentRef.current;
    const start = el?.selectionStart ?? content.length;
    const end = el?.selectionEnd ?? content.length;
    setContent(content.slice(0, start) + tag + content.slice(end));
    requestAnimationFrame(() => {
      el?.focus();
      el?.setSelectionRange(start + tag.length, start + tag.length);
    });
  };

  /** Create the draft, or update it if it already exists. Returns its id. */
  const persistDraft = async (): Promise<string> => {
    if (!user) throw new Error("Not signed in");
    if (editingId) {
      const { error } = await supabase
        .from("campaigns")
        .update({ subject: subject.trim(), content, template_id: templateId })
        .eq("id", editingId);
      if (error) throw error;
      return editingId;
    }
    const { data, error } = await supabase
      .from("campaigns")
      .insert({ subject: subject.trim(), content, template_id: templateId, status: "draft", user_id: user.id })
      .select("id")
      .single();
    if (error) throw error;
    setEditingId(data.id);
    return data.id;
  };

  const validate = (needContent: boolean): boolean => {
    if (!subject.trim() || (needContent && !content.trim())) {
      toast({
        title: "Missing fields",
        description: needContent ? "Please fill in the subject and content." : "Please enter a subject.",
        variant: "destructive",
      });
      return false;
    }
    return true;
  };

  const handleSaveDraft = async () => {
    if (!validate(false)) return;
    setIsSaving(true);
    try {
      await persistDraft();
      toast({ title: "Draft saved", description: "You can pick it up again from the History tab." });
      await fetchData();
    } catch (error) {
      console.error("Error saving draft:", error);
      toast({ title: "Error saving draft", description: "Could not save the draft. Please try again.", variant: "destructive" });
    } finally {
      setIsSaving(false);
    }
  };

  const handleSendTest = async () => {
    if (!validate(true)) return;
    setIsTesting(true);
    try {
      const result = await emailService.sendTestCampaign(subject.trim(), content);
      if (result.dryRun) {
        toast({
          title: "Email delivery is not set up",
          description: "The server has no email provider key (USESEND_API_KEY), so nothing was actually sent.",
          variant: "destructive",
        });
      } else {
        const inbox = result.sentTo ?? "your account";
        toast(
          result.waiting
            ? { title: "Test email accepted", description: `It is still waiting to be sent to ${inbox}. If it has not arrived in a few minutes, look it up in useSend.` }
            : { title: "Test email sent", description: `Check the inbox of ${inbox}.` },
        );
      }
    } catch (error) {
      toast({
        title: "Could not send the test",
        description: error instanceof Error ? error.message : "Please try again.",
        variant: "destructive",
      });
    } finally {
      setIsTesting(false);
    }
  };

  /** Send, or go on sending, and tell the owner exactly how it ended. */
  const runCampaign = async (id: string, fromComposer: boolean) => {
    setActive({ id, progress: null });
    try {
      const result = await sendUntilDone(() => emailService.sendCampaign(id), {
        onProgress: (progress) => {
          setActive({ id, progress });
          fetchData();
        },
      });
      const sent = result.delivered ?? 0;
      const people = (n: number) => `${n.toLocaleString()} ${n === 1 ? "person" : "people"}`;

      if (result.dryRun) {
        toast({
          title: "Nothing was sent",
          description: "The server has no email provider key (USESEND_API_KEY). Your campaign is still a draft.",
          variant: "destructive",
        });
        return;
      }
      if (result.status === "failed" && sent === 0) {
        toast({ title: "Campaign was not sent", description: result.error ?? "Please try again.", variant: "destructive" });
        return;
      }

      if (fromComposer) resetComposer();
      setTab("history");
      if (result.status === "sent") {
        toast({
          title: "Campaign sent",
          description:
            result.delivered === undefined
              ? "Everybody on your list has been handled."
              : `Sent to ${people(sent)}.${result.failed ? ` ${people(result.failed)} could not be reached.` : ""}`,
        });
      } else if (result.status === "failed") {
        toast({
          title: `Stopped after ${people(sent)}`,
          description: `${result.error ?? ""} Nobody was mailed twice: press Continue to send the rest.`.trim(),
          variant: "destructive",
        });
      } else {
        toast({ title: "Still being sent", description: "Something else is working on this campaign. Check back in a few minutes." });
      }
    } catch (error) {
      console.error("Error sending campaign:", error);
      toast({
        title: "Sending was interrupted",
        description: `${error instanceof Error ? error.message : "Please try again."} The History tab shows who has been reached.`,
        variant: "destructive",
      });
    } finally {
      setActive(null);
      fetchData();
    }
  };

  const handleSend = async () => {
    setConfirmSend(false);
    if (!validate(true)) return;
    let id: string;
    setIsSaving(true);
    try {
      id = await persistDraft();
    } catch (error) {
      toast({ title: "Could not save the campaign", description: (error as { message?: string })?.message, variant: "destructive" });
      return;
    } finally {
      setIsSaving(false);
    }
    await runCampaign(id, true);
  };

  const handleSchedule = async (at: Date) => {
    setScheduleOpen(false);
    if (!validate(true)) return;
    setIsSaving(true);
    try {
      const id = await persistDraft();
      const { error } = await supabase.rpc("schedule_campaign", { p_campaign_id: id, p_at: at.toISOString() });
      if (error) throw error;
      toast({ title: "Scheduled", description: `Goes out ${format(at, "EEE, MMM d 'at' HH:mm")}.` });
      resetComposer();
      setTab("history");
    } catch (error) {
      toast({ title: "Could not schedule", description: (error as { message?: string })?.message, variant: "destructive" });
    } finally {
      setIsSaving(false);
      fetchData();
    }
  };

  const handleUnschedule = async (campaign: CampaignSummary) => {
    const { data, error } = await supabase.rpc("unschedule_campaign", { p_campaign_id: campaign.id });
    if (error || !data) {
      toast({ title: "Could not cancel", description: error?.message ?? "It is already being sent.", variant: "destructive" });
    } else {
      toast({ title: "Schedule cancelled", description: "It is a draft again." });
    }
    fetchData();
  };

  const handleDelete = async () => {
    if (!campaignToDelete) return;
    const { error } = await supabase.from("campaigns").delete().eq("id", campaignToDelete.id);
    if (error) {
      toast({ title: "Could not delete", description: "Please try again.", variant: "destructive" });
    } else {
      if (editingId === campaignToDelete.id) resetComposer();
      toast({ title: "Deleted" });
      fetchData();
    }
    setCampaignToDelete(null);
  };

  const busy = isSending || isSaving || isTesting;

  return (
    <Layout>
      <div className="space-y-6">
        {/* Header */}
        <div className="animate-slide-up">
          <h1 className="text-3xl font-bold text-foreground">Campaigns</h1>
          <p className="text-muted-foreground mt-1">Create and manage your email campaigns.</p>
        </div>

        <Tabs value={tab} onValueChange={setTab} className="space-y-6">
          <TabsList className="bg-muted/50">
            <TabsTrigger value="compose" className="gap-2">
              <Mail className="h-4 w-4" />
              Compose
            </TabsTrigger>
            <TabsTrigger value="history" className="gap-2">
              <Clock className="h-4 w-4" />
              History
            </TabsTrigger>
          </TabsList>

          <TabsContent value="compose" className="space-y-6 animate-fade-in">
            <Card>
              <CardHeader>
                <div className="flex items-start justify-between gap-4">
                  <div>
                    <CardTitle>{editingId ? "Edit Campaign" : "Create New Campaign"}</CardTitle>
                    <CardDescription>
                      Compose your email and send it to {activeCount.toLocaleString()} active{" "}
                      {activeCount === 1 ? "subscriber" : "subscribers"}.
                    </CardDescription>
                  </div>
                  <div className="flex shrink-0 flex-wrap justify-end gap-2">
                    <Button variant="outline" size="sm" className="gap-2" onClick={openPicker} disabled={busy}>
                      <LayoutTemplate className="h-4 w-4" />
                      Start from template
                    </Button>
                    {(editingId || subject || content) && (
                      <Button variant="ghost" size="sm" onClick={resetComposer} disabled={busy}>
                        Start a new one
                      </Button>
                    )}
                  </div>
                </div>
              </CardHeader>
              <CardContent className="space-y-6">
                <div className="space-y-2">
                  <Label htmlFor="subject">Subject Line</Label>
                  <Input
                    id="subject"
                    placeholder="Enter your email subject..."
                    value={subject}
                    maxLength={200}
                    onChange={(e) => setSubject(e.target.value)}
                  />
                </div>
                <div className="space-y-2">
                  <div className="flex flex-wrap items-end justify-between gap-2">
                    <Label htmlFor="content">Email Content</Label>
                    <div className="flex rounded-lg border border-border p-0.5" role="group" aria-label="Editor view">
                      {(
                        [
                          ["edit", PenLine, "Write"],
                          ["preview", Eye, "Preview"],
                        ] as const
                      ).map(([value, Icon, label]) => (
                        <button
                          key={value}
                          type="button"
                          aria-pressed={view === value}
                          onClick={() => setView(value)}
                          className={cn(
                            "flex items-center gap-1.5 rounded-md px-3 py-1 text-sm font-medium transition-colors",
                            view === value ? "bg-primary text-primary-foreground" : "text-muted-foreground hover:text-foreground",
                          )}
                        >
                          <Icon className="h-3.5 w-3.5" />
                          {label}
                        </button>
                      ))}
                    </div>
                  </div>

                  {templateId && (
                    <p className="rounded-md bg-primary/5 px-3 py-2 text-xs text-muted-foreground">
                      Built from a template. To change the design, edit it in{" "}
                      <Link to={`/templates/${templateId}`} className="font-medium text-primary hover:underline">
                        the template editor
                      </Link>{" "}
                      and start from it again, or edit the HTML here directly.
                    </p>
                  )}

                  {view === "edit" ? (
                    <>
                      <Textarea
                        id="content"
                        ref={contentRef}
                        placeholder={"Hi {{first_name}},\n\nWrite your email here. Blank lines start a new paragraph."}
                        className={cn("min-h-[300px] resize-y", templateId && "font-mono text-xs")}
                        value={content}
                        onChange={(e) => setContent(e.target.value)}
                      />
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-muted-foreground">Insert:</span>
                        {MERGE_TAGS.map((tag) => (
                          <button
                            key={tag}
                            type="button"
                            onClick={() => insertMergeTag(tag)}
                            className="rounded-md border border-border bg-muted/50 px-2 py-0.5 font-mono text-xs text-foreground transition-colors hover:border-primary/50 hover:bg-accent"
                          >
                            {tag}
                          </button>
                        ))}
                      </div>
                      <p className="text-xs text-muted-foreground">
                        Plain text or HTML. An unsubscribe link and your postal address (Settings) are added automatically.
                      </p>
                    </>
                  ) : content.trim() ? (
                    <EmailPreview subject={subject} content={content} />
                  ) : (
                    <div className="flex min-h-[300px] items-center justify-center rounded-xl border border-dashed border-border text-sm text-muted-foreground">
                      Nothing to preview yet. Write something, or start from a template.
                    </div>
                  )}
                </div>
                <div className="flex flex-col gap-4 pt-4 border-t border-border sm:flex-row sm:items-center sm:justify-between">
                  <p className="text-sm text-muted-foreground">
                    This email will be sent to{" "}
                    <span className="font-semibold text-foreground">{activeCount.toLocaleString()}</span> active{" "}
                    {activeCount === 1 ? "subscriber" : "subscribers"}
                  </p>
                  <div className="flex flex-wrap gap-3">
                    <Button variant="outline" onClick={handleSaveDraft} disabled={busy}>
                      {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : "Save Draft"}
                    </Button>
                    <Button variant="outline" className="gap-2" onClick={handleSendTest} disabled={busy}>
                      {isTesting ? <Loader2 className="h-4 w-4 animate-spin" /> : <FlaskConical className="h-4 w-4" />}
                      Send test to me
                    </Button>
                    {schedulerReady && (
                      <Button
                        variant="outline"
                        className="gap-2"
                        onClick={() => (validate(true) ? setScheduleOpen(true) : undefined)}
                        disabled={busy}
                      >
                        <CalendarClock className="h-4 w-4" />
                        Send later
                      </Button>
                    )}
                    <Button
                      variant="gradient"
                      className="gap-2"
                      onClick={() => (validate(true) ? setConfirmSend(true) : undefined)}
                      disabled={busy || activeCount === 0}
                    >
                      {isSending ? (
                        <>
                          <Loader2 className="h-4 w-4 animate-spin" />
                          Sending...
                        </>
                      ) : (
                        <>
                          <Send className="h-4 w-4" />
                          Send Campaign
                        </>
                      )}
                    </Button>
                  </div>
                </div>
                {isSending && (
                  <div className="space-y-2" role="status">
                    <Progress value={active.progress ? (active.progress.done / active.progress.total) * 100 : 0} aria-label="Sending progress" />
                    <p className="text-sm text-muted-foreground">
                      {active.progress
                        ? `${active.progress.done.toLocaleString()} of ${active.progress.total.toLocaleString()} handled. `
                        : "Sending in batches. "}
                      {schedulerReady
                        ? "You can leave this page: the server finishes it."
                        : "Keep this tab open. If it closes, you can continue from History and nobody is mailed twice."}
                    </p>
                  </div>
                )}
                {activeCount === 0 && !isLoading && (
                  <p className="text-sm text-muted-foreground">
                    You have no active subscribers yet. Add some on the Subscribers page, or share a newsletter form.
                  </p>
                )}
              </CardContent>
            </Card>
          </TabsContent>

          <TabsContent value="history" className="space-y-4 animate-fade-in">
            <CampaignHistory
              campaigns={campaigns}
              stats={stats}
              loading={isLoading}
              hasMore={hasMore}
              onLoadMore={() => setLimit((n) => n + PAGE)}
              active={active}
              schedulerReady={schedulerReady}
              onEdit={(c) => loadIntoComposer(c, false)}
              onDuplicate={(c) => loadIntoComposer(c, true)}
              onContinue={setToContinue}
              onUnschedule={handleUnschedule}
              onDelete={setCampaignToDelete}
            />
          </TabsContent>
        </Tabs>
      </div>

      <Dialog open={pickerOpen} onOpenChange={setPickerOpen}>
        <DialogContent className="max-w-lg">
          <DialogHeader>
            <DialogTitle>Start from a template</DialogTitle>
            <DialogDescription>The template's design becomes this campaign's content. The template itself isn't changed.</DialogDescription>
          </DialogHeader>
          {templates === null ? (
            <div className="flex justify-center py-10">
              <Loader2 className="h-6 w-6 animate-spin text-primary" />
            </div>
          ) : templates.length === 0 ? (
            <div className="py-8 text-center">
              <p className="text-sm text-muted-foreground">You don't have any templates yet.</p>
              <Button asChild variant="gradient" className="mt-4">
                <Link to="/templates/new">Create a template</Link>
              </Button>
            </div>
          ) : (
            <ul className="max-h-[50vh] space-y-2 overflow-y-auto pr-1">
              {templates.map((t) => (
                <li key={t.id}>
                  <button
                    type="button"
                    onClick={() => chooseTemplate(t)}
                    className="flex w-full items-center gap-3 rounded-lg border border-border p-3 text-left transition-colors hover:border-primary/50 hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                  >
                    <div className="rounded-md bg-primary/10 p-2 text-primary">
                      <LayoutTemplate className="h-4 w-4" />
                    </div>
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium text-foreground">{t.name}</p>
                      <p className="truncate text-xs text-muted-foreground">{t.subject || "No default subject"}</p>
                    </div>
                    <span className="shrink-0 text-xs text-muted-foreground">{format(new Date(t.updated_at), "MMM d")}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!pendingTemplate} onOpenChange={(open) => !open && setPendingTemplate(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Replace what you've written?</AlertDialogTitle>
            <AlertDialogDescription>
              The content of this campaign will be replaced by “{pendingTemplate?.name}”. Your subject line is kept.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => pendingTemplate && applyTemplate(pendingTemplate)}>Replace</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      {/* Sending is irreversible: always confirm, and say to how many people. */}
      <AlertDialog open={confirmSend} onOpenChange={setConfirmSend}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Send to {activeCount.toLocaleString()} {activeCount === 1 ? "person" : "people"}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              “{subject.trim()}” will be emailed to every active subscriber right now. This can't be undone. Not sure how
              it looks? Cancel and use “Send test to me” first.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={handleSend}>Send now</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ScheduleDialog open={scheduleOpen} onOpenChange={setScheduleOpen} onSchedule={handleSchedule} />

      <AlertDialog open={!!toContinue} onOpenChange={(open) => !open && setToContinue(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>
              Send “{toContinue?.subject}” to the remaining {(stats.get(toContinue?.id ?? "")?.remaining ?? 0).toLocaleString()}?
            </AlertDialogTitle>
            <AlertDialogDescription>
              People who already have it are left out, and so is anybody who unsubscribed since. {toContinue?.last_error}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              onClick={() => {
                const id = toContinue?.id;
                setToContinue(null);
                if (id) runCampaign(id, false);
              }}
            >
              Continue sending
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog open={!!campaignToDelete} onOpenChange={(open) => !open && setCampaignToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this campaign?</AlertDialogTitle>
            <AlertDialogDescription>“{campaignToDelete?.subject}” will be permanently removed.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={handleDelete}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}

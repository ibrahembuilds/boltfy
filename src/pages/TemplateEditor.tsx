import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useNavigate, useParams } from "react-router-dom";
import { Layout } from "@/components/layout/Layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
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
import { EmailTemplateEditor } from "@/components/templates/EmailTemplateEditor";
import { EmailPreview } from "@/components/email/EmailPreview";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { type EmailBlock, blocksPreviewText, parseBlocks, renderBlocksToHtml } from "@/lib/emailBlocks";
import { ArrowLeft, Eye, Loader2, Save, Send } from "lucide-react";

interface Snapshot {
  name: string;
  subject: string;
  blocks: EmailBlock[];
}

const serialize = (s: Snapshot) => JSON.stringify(s);

export default function TemplateEditor() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();

  const [templateId, setTemplateId] = useState<string | null>(id ?? null);
  const [name, setName] = useState("");
  const [subject, setSubject] = useState("");
  const [blocks, setBlocks] = useState<EmailBlock[]>([]);
  const [isLoading, setIsLoading] = useState(!!id);
  const [isSaving, setIsSaving] = useState(false);
  const [previewOpen, setPreviewOpen] = useState(false);
  const [confirmLeave, setConfirmLeave] = useState<string | null>(null);
  const savedRef = useRef(serialize({ name: "", subject: "", blocks: [] }));

  const current = useMemo(() => serialize({ name, subject, blocks }), [name, subject, blocks]);
  const isDirty = current !== savedRef.current;
  const html = useMemo(() => renderBlocksToHtml(blocks), [blocks]);

  // Load an existing template.
  useEffect(() => {
    if (!id || !user) return;
    let cancelled = false;
    (async () => {
      const { data, error } = await supabase
        .from("email_templates")
        .select("id, name, subject, content")
        .eq("id", id)
        .eq("user_id", user.id)
        .maybeSingle();
      if (cancelled) return;
      if (error || !data) {
        toast({ title: "Template not found", description: "It may have been deleted.", variant: "destructive" });
        navigate("/templates", { replace: true });
        return;
      }
      const loaded = { name: data.name, subject: data.subject ?? "", blocks: parseBlocks(data.content) };
      setName(loaded.name);
      setSubject(loaded.subject);
      setBlocks(loaded.blocks);
      savedRef.current = serialize(loaded);
      setIsLoading(false);
    })();
    return () => {
      cancelled = true;
    };
  }, [id, user, navigate, toast]);

  // Warn before closing the tab with unsaved work.
  useEffect(() => {
    if (!isDirty) return;
    const onBeforeUnload = (e: BeforeUnloadEvent) => {
      e.preventDefault();
      e.returnValue = "";
    };
    window.addEventListener("beforeunload", onBeforeUnload);
    return () => window.removeEventListener("beforeunload", onBeforeUnload);
  }, [isDirty]);

  const save = useCallback(async (): Promise<string | null> => {
    if (!user) return null;
    if (!name.trim()) {
      toast({ title: "Name your template", description: "Give it a name so you can find it later.", variant: "destructive" });
      document.getElementById("templateName")?.focus();
      return null;
    }
    setIsSaving(true);
    try {
      const row = {
        name: name.trim(),
        subject: subject.trim() || null,
        content: JSON.parse(JSON.stringify(blocks)),
        preview_text: blocksPreviewText(blocks),
      };
      let savedId = templateId;
      if (templateId) {
        const { error } = await supabase.from("email_templates").update(row).eq("id", templateId);
        if (error) throw error;
      } else {
        const { data, error } = await supabase
          .from("email_templates")
          .insert({ ...row, user_id: user.id })
          .select("id")
          .single();
        if (error) throw error;
        savedId = data.id;
        setTemplateId(data.id);
        // Further saves update this row instead of creating copies.
        window.history.replaceState(window.history.state, "", `/templates/${data.id}`);
      }
      savedRef.current = serialize({ name, subject, blocks });
      toast({ title: "Template saved" });
      return savedId;
    } catch (error) {
      console.error("Error saving template:", error);
      toast({ title: "Could not save the template", description: "Please try again.", variant: "destructive" });
      return null;
    } finally {
      setIsSaving(false);
    }
  }, [user, name, subject, blocks, templateId, toast]);

  // Cmd/Ctrl+S saves.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "s") {
        e.preventDefault();
        if (!isSaving) save();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [save, isSaving]);

  const leaveTo = (path: string) => (isDirty ? setConfirmLeave(path) : navigate(path));

  const handleUseInCampaign = async () => {
    if (!html) {
      toast({
        title: "Nothing to send yet",
        description: "Add a heading, text, image or button with content first.",
        variant: "destructive",
      });
      return;
    }
    const savedId = isDirty || !templateId ? await save() : templateId;
    if (savedId) navigate(`/campaigns?template=${savedId}`);
  };

  if (isLoading) {
    return (
      <Layout>
        <div className="flex items-center justify-center py-24" role="status" aria-label="Loading template">
          <Loader2 className="h-8 w-8 animate-spin text-primary" />
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="space-y-6">
        {/* Header */}
        <div className="flex flex-col gap-4 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex items-center gap-3">
            <Button variant="ghost" size="icon" aria-label="Back to templates" onClick={() => leaveTo("/templates")}>
              <ArrowLeft className="h-5 w-5" />
            </Button>
            <div>
              <h1 className="text-2xl font-bold text-foreground sm:text-3xl">
                {templateId ? "Edit template" : "New template"}
              </h1>
              <p className="text-sm text-muted-foreground">
                {isSaving ? "Saving…" : isDirty ? "Unsaved changes" : templateId ? "All changes saved" : "Not saved yet"}
              </p>
            </div>
          </div>
          <div className="flex flex-wrap gap-2">
            <Button variant="outline" className="gap-2" onClick={() => setPreviewOpen(true)}>
              <Eye className="h-4 w-4" />
              Preview
            </Button>
            <Button variant="outline" className="gap-2" onClick={handleUseInCampaign} disabled={isSaving}>
              <Send className="h-4 w-4" />
              Use in campaign
            </Button>
            <Button variant="gradient" className="gap-2" onClick={save} disabled={isSaving || (!isDirty && !!templateId)}>
              {isSaving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Save className="h-4 w-4" />}
              Save
            </Button>
          </div>
        </div>

        {/* Details */}
        <div className="grid gap-4 rounded-xl border border-border bg-card p-4 sm:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor="templateName">Template name</Label>
            <Input
              id="templateName"
              placeholder="Monthly newsletter"
              value={name}
              maxLength={120}
              onChange={(e) => setName(e.target.value)}
            />
          </div>
          <div className="space-y-1.5">
            <Label htmlFor="subject">Default subject line</Label>
            <Input
              id="subject"
              placeholder="What's new this month"
              value={subject}
              maxLength={200}
              onChange={(e) => setSubject(e.target.value)}
            />
          </div>
        </div>

        <EmailTemplateEditor blocks={blocks} onBlocksChange={setBlocks} />
      </div>

      <Dialog open={previewOpen} onOpenChange={setPreviewOpen}>
        <DialogContent className="max-w-3xl">
          <DialogHeader>
            <DialogTitle>Preview</DialogTitle>
            <DialogDescription>
              Exactly what subscribers receive, including the footer. Empty blocks, and buttons or images without a valid
              link, are left out.
            </DialogDescription>
          </DialogHeader>
          {html ? (
            <EmailPreview subject={subject} content={html} height={520} />
          ) : (
            <p className="py-10 text-center text-sm text-muted-foreground">Nothing to preview yet. Add some content first.</p>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!confirmLeave} onOpenChange={(open) => !open && setConfirmLeave(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Leave without saving?</AlertDialogTitle>
            <AlertDialogDescription>Your changes to this template will be lost.</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep editing</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90"
              onClick={() => {
                const to = confirmLeave;
                setConfirmLeave(null);
                if (to) navigate(to);
              }}
            >
              Discard changes
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}

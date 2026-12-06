import { useState, useEffect, useCallback, useMemo } from "react";
import { Link, useNavigate } from "react-router-dom";
import { Layout } from "@/components/layout/Layout";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Card } from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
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
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import type { Tables } from "@/integrations/supabase/types";
import { useAuth } from "@/contexts/AuthContext";
import { parseBlocks, renderBlocksToHtml } from "@/lib/emailBlocks";
import { Copy, FileText, MoreHorizontal, Pencil, Plus, Search, Send, Trash2 } from "lucide-react";
import { formatDistanceToNow } from "date-fns";

type Template = Tables<"email_templates">;

/** A scaled-down render of the email body. The HTML is escaped and URL-checked by renderBlocksToHtml. */
function TemplateThumbnail({ content }: { content: Template["content"] }) {
  const html = useMemo(() => renderBlocksToHtml(parseBlocks(content)), [content]);
  return (
    <div className="relative h-44 overflow-hidden bg-slate-100 dark:bg-slate-900/60" aria-hidden="true">
      {html ? (
        <div className="absolute left-1/2 top-4 w-[600px] origin-top -translate-x-1/2 scale-[0.45]">
          <div
            className="pointer-events-none rounded-2xl bg-white p-8 text-[16px] leading-[1.7] text-slate-800 shadow"
            style={{ fontFamily: "-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif" }}
            dangerouslySetInnerHTML={{ __html: html }}
          />
        </div>
      ) : (
        <div className="flex h-full items-center justify-center text-sm text-muted-foreground">Empty template</div>
      )}
      <div className="pointer-events-none absolute inset-x-0 bottom-0 h-12 bg-gradient-to-t from-slate-100 dark:from-slate-900" />
    </div>
  );
}

export default function Templates() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();
  const [templates, setTemplates] = useState<Template[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [query, setQuery] = useState("");
  const [templateToDelete, setTemplateToDelete] = useState<Template | null>(null);

  const fetchTemplates = useCallback(async () => {
    if (!user) return;
    const { data, error } = await supabase
      .from("email_templates")
      .select("*")
      .eq("user_id", user.id)
      .order("updated_at", { ascending: false });
    if (error) {
      console.error("Error fetching templates:", error);
      toast({ title: "Error loading templates", description: "Please try again.", variant: "destructive" });
    } else {
      setTemplates(data || []);
    }
    setIsLoading(false);
  }, [user, toast]);

  useEffect(() => {
    fetchTemplates();
  }, [fetchTemplates]);

  const visible = useMemo(() => {
    const q = query.trim().toLowerCase();
    if (!q) return templates;
    return templates.filter((t) => t.name.toLowerCase().includes(q) || (t.subject ?? "").toLowerCase().includes(q));
  }, [templates, query]);

  const handleDelete = async (template: Template) => {
    const { error } = await supabase.from("email_templates").delete().eq("id", template.id);
    if (error) {
      toast({ title: "Could not delete the template", description: "Please try again.", variant: "destructive" });
      return;
    }
    setTemplates((prev) => prev.filter((t) => t.id !== template.id));
    toast({ title: "Template deleted", description: `“${template.name}” was removed.` });
  };

  const handleDuplicate = async (template: Template) => {
    if (!user) return;
    const { error } = await supabase.from("email_templates").insert({
      name: `${template.name} (copy)`,
      subject: template.subject,
      content: template.content,
      preview_text: template.preview_text,
      user_id: user.id,
    });
    if (error) {
      toast({ title: "Could not duplicate the template", description: "Please try again.", variant: "destructive" });
      return;
    }
    toast({ title: "Template duplicated" });
    fetchTemplates();
  };

  return (
    <Layout>
      <div className="space-y-6">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h1 className="text-3xl font-bold text-foreground">Email Templates</h1>
            <p className="mt-1 text-muted-foreground">Design an email once, then start any campaign from it.</p>
          </div>
          <Button variant="gradient" className="gap-2" onClick={() => navigate("/templates/new")}>
            <Plus className="h-4 w-4" />
            New template
          </Button>
        </div>

        {templates.length > 6 && (
          <div className="relative max-w-sm">
            <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              aria-label="Search templates"
              placeholder="Search by name or subject"
              value={query}
              onChange={(e) => setQuery(e.target.value)}
              className="pl-9"
            />
          </div>
        )}

        {isLoading ? (
          <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-64 rounded-xl" />
            ))}
          </div>
        ) : templates.length === 0 ? (
          <Card className="flex flex-col items-center justify-center px-6 py-16 text-center">
            <div className="mb-4 rounded-full bg-accent p-4">
              <FileText className="h-8 w-8 text-accent-foreground" />
            </div>
            <h3 className="mb-2 text-lg font-semibold text-foreground">No templates yet</h3>
            <p className="mb-6 max-w-sm text-muted-foreground">
              Build a reusable email with headings, text, images and buttons. You can start any campaign from it.
            </p>
            <Button variant="gradient" className="gap-2" onClick={() => navigate("/templates/new")}>
              <Plus className="h-4 w-4" />
              Create your first template
            </Button>
          </Card>
        ) : visible.length === 0 ? (
          <p className="py-10 text-center text-muted-foreground">No templates match “{query}”.</p>
        ) : (
          <div className="grid gap-6 sm:grid-cols-2 xl:grid-cols-3">
            {visible.map((template) => (
              <Card key={template.id} className="group overflow-hidden transition-shadow hover:shadow-lg">
                <Link
                  to={`/templates/${template.id}`}
                  className="block focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring"
                  aria-label={`Edit ${template.name}`}
                >
                  <TemplateThumbnail content={template.content} />
                </Link>
                <div className="flex items-start justify-between gap-2 border-t border-border p-4">
                  <div className="min-w-0">
                    <Link to={`/templates/${template.id}`} className="block truncate font-semibold text-foreground hover:underline">
                      {template.name}
                    </Link>
                    <p className="truncate text-sm text-muted-foreground">{template.subject || "No default subject"}</p>
                    <p className="mt-1 text-xs text-muted-foreground">
                      Edited {formatDistanceToNow(new Date(template.updated_at), { addSuffix: true })}
                    </p>
                  </div>
                  <DropdownMenu>
                    <DropdownMenuTrigger asChild>
                      <Button variant="ghost" size="icon" className="shrink-0" aria-label={`Actions for ${template.name}`}>
                        <MoreHorizontal className="h-4 w-4" />
                      </Button>
                    </DropdownMenuTrigger>
                    <DropdownMenuContent align="end">
                      <DropdownMenuItem onClick={() => navigate(`/campaigns?template=${template.id}`)}>
                        <Send className="mr-2 h-4 w-4" />
                        Use in campaign
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => navigate(`/templates/${template.id}`)}>
                        <Pencil className="mr-2 h-4 w-4" />
                        Edit
                      </DropdownMenuItem>
                      <DropdownMenuItem onClick={() => handleDuplicate(template)}>
                        <Copy className="mr-2 h-4 w-4" />
                        Duplicate
                      </DropdownMenuItem>
                      <DropdownMenuSeparator />
                      <DropdownMenuItem
                        className="text-destructive focus:text-destructive"
                        onClick={() => setTemplateToDelete(template)}
                      >
                        <Trash2 className="mr-2 h-4 w-4" />
                        Delete
                      </DropdownMenuItem>
                    </DropdownMenuContent>
                  </DropdownMenu>
                </div>
              </Card>
            ))}
          </div>
        )}
      </div>

      <AlertDialog open={!!templateToDelete} onOpenChange={(open) => !open && setTemplateToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this template?</AlertDialogTitle>
            <AlertDialogDescription>
              “{templateToDelete?.name}” will be permanently removed. Campaigns already made from it keep their content.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive hover:bg-destructive/90"
              onClick={() => {
                if (templateToDelete) handleDelete(templateToDelete);
                setTemplateToDelete(null);
              }}
            >
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Layout>
  );
}

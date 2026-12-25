import { useState, useEffect, useCallback } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Layout } from "@/components/layout/Layout";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { useAuth } from "@/contexts/AuthContext";
import { Plus, FileText, Loader2, Trash2, Database, Edit, Link2, Copy, ExternalLink, Clock, Users } from "lucide-react";
import { format } from "date-fns";
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle, AlertDialogTrigger } from "@/components/ui/alert-dialog";
import { Input } from "@/components/ui/input";
import { Checkbox } from "@/components/ui/checkbox";
import { ResponsesTable } from "@/components/forms/ResponsesTable";
import type { Json } from "@/integrations/supabase/types";

interface CustomForm {
  id: string;
  name: string;
  slug: string;
  description: string | null;
  fields: Json;
  created_at: string;
  submission_count?: number;
}

interface Submission {
  id: string;
  created_at: string;
  form_name: string | null;
  metadata: Json;
  form_id: string | null;
}

export default function Forms() {
  const navigate = useNavigate();
  const { toast } = useToast();
  const { user } = useAuth();
  const [forms, setForms] = useState<CustomForm[]>([]);
  const [loading, setLoading] = useState(true);
  const [searchParams, setSearchParams] = useSearchParams();
  const tab = searchParams.get("tab") === "responses" ? "responses" : "forms";
  const [unseen, setUnseen] = useState(0);
  // Goes up when a response comes in while the page is open, to reload the table.
  const [arrivals, setArrivals] = useState(0);
  const [alsoResponses, setAlsoResponses] = useState(false);
  const [totalResponses, setTotalResponses] = useState(0);

  const fetchData = useCallback(async () => {
    if (!user) return;
    setLoading(true);

    // "New" means: arrived since this browser last showed the responses.
    const seenKey = `responses_seen_${user.id}`;
    let since: string | null = null;
    try {
      since = localStorage.getItem(seenKey);
      if (!since) localStorage.setItem(seenKey, new Date().toISOString());
    } catch {
      /* storage blocked: no badge */
    }

    const [formsRes, countsRes, totalRes, unseenRes] = await Promise.all([
      supabase.from("custom_forms").select("*").eq("user_id", user.id).order("created_at", { ascending: false }),
      supabase.rpc("get_form_submission_counts"),
      supabase.from("form_submissions").select("id", { count: "exact", head: true }).eq("user_id", user.id),
      since
        ? supabase.from("form_submissions").select("id", { count: "exact", head: true }).eq("user_id", user.id).gt("created_at", since)
        : null,
    ]);

    // Real per-form totals from the database, not a count of the rows we happen to have loaded.
    const counts = new Map<string, number>();
    (countsRes.data ?? []).forEach((c) => counts.set(c.form_id, Number(c.submissions)));

    if (formsRes.data) {
      setForms(formsRes.data.map((form) => ({ ...form, submission_count: counts.get(form.id) ?? 0 })));
    }
    if (formsRes.error) {
      toast({ title: "Could not load your forms", description: "Please try again.", variant: "destructive" });
    }
    setUnseen(unseenRes?.count ?? 0);
    setTotalResponses(totalRes.count ?? 0); // also counts responses to forms that are gone

    setLoading(false);
  }, [user, toast]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Looking at the responses makes them seen.
  useEffect(() => {
    if (!user || tab !== "responses") return;
    setUnseen(0);
    try {
      localStorage.setItem(`responses_seen_${user.id}`, new Date().toISOString());
    } catch {
      /* storage blocked */
    }
  }, [user, tab, arrivals, loading]);

  useEffect(() => {
    if (!user) return;

    const channel = supabase
      .channel('form-submissions')
      .on(
        'postgres_changes',
        {
          event: 'INSERT',
          schema: 'public',
          table: 'form_submissions',
          filter: `user_id=eq.${user.id}`,
        },
        (payload) => {
          const newSubmission = payload.new as Submission;
          setUnseen((n) => n + 1);
          setArrivals((n) => n + 1);
          setTotalResponses((n) => n + 1);
          setForms((prev) =>
            prev.map((f) =>
              f.id === newSubmission.form_id ? { ...f, submission_count: (f.submission_count ?? 0) + 1 } : f
            )
          );

          toast({
            title: "New Response",
            description: `Someone filled out "${newSubmission.form_name || 'your form'}"`,
          });
        }
      )
      .subscribe();

    return () => {
      supabase.removeChannel(channel);
    };
  }, [user, toast]);

  const handleDelete = async (form: CustomForm) => {
    // Responses first: once the form is gone they no longer say which form they belonged to.
    if (alsoResponses) {
      const { error } = await supabase.from("form_submissions").delete().eq("form_id", form.id);
      if (error) {
        toast({ title: "Nothing was deleted", description: "The responses could not be deleted. Please try again.", variant: "destructive" });
        return;
      }
    }
    const { error } = await supabase.from("custom_forms").delete().eq("id", form.id);
    if (error) {
      toast({ title: "Could not delete the form", description: "Please try again.", variant: "destructive" });
    } else {
      toast({ title: "Form deleted", description: alsoResponses ? "Its responses are deleted too." : undefined });
    }
    setArrivals((n) => n + 1);
    fetchData();
  };

  const getFieldCount = (fields: Json): number => {
    return Array.isArray(fields) ? fields.length : 0;
  };

  const copyFormLink = (form: CustomForm) => {
    const link = `${window.location.origin}/f/${form.slug || form.id}`;
    navigator.clipboard.writeText(link);
    toast({
      title: "Link Copied",
      description: "Share this link with your clients",
    });
  };

  const getFormLink = (form: CustomForm) => {
    return `${window.location.origin}/f/${form.slug || form.id}`;
  };

  if (loading) {
    return (
      <Layout>
        <div className="flex items-center justify-center h-64">
          <Loader2 className="h-8 w-8 animate-spin text-brand" />
        </div>
      </Layout>
    );
  }

  return (
    <Layout>
      <div className="space-y-8">
        {/* Header */}
        <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div>
            <h1 className="text-2xl sm:text-3xl font-bold text-foreground">Forms</h1>
            <p className="text-muted-foreground mt-1 text-sm sm:text-base">
              Create and manage your forms
            </p>
          </div>
          <Button
            onClick={() => navigate("/forms/new")}
            className="bg-gradient-to-r from-brand to-purple-500 hover:from-brand-dark hover:to-purple-600 shadow-lg shadow-brand/25 w-full sm:w-auto"
          >
            <Plus className="h-4 w-4 mr-2" />
            Create Form
          </Button>
        </div>

        <Tabs
          value={tab}
          onValueChange={(value) => setSearchParams(value === "responses" ? { tab: "responses" } : {}, { replace: true })}
          className="space-y-4 sm:space-y-6"
        >
          <TabsList className="bg-muted border border-border w-full sm:w-auto overflow-x-auto">
            <TabsTrigger value="forms" className="gap-1 sm:gap-2 text-xs sm:text-sm data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">
              <FileText className="h-4 w-4" />
              <span>Forms ({forms.length})</span>
            </TabsTrigger>
            <TabsTrigger value="responses" className="gap-1 sm:gap-2 text-xs sm:text-sm relative data-[state=active]:bg-primary data-[state=active]:text-primary-foreground">
              <Database className="h-4 w-4" />
              <span>Responses ({totalResponses})</span>
              {unseen > 0 && (
                <span className="absolute -top-1 -right-1 h-5 min-w-5 px-1 bg-destructive text-destructive-foreground text-xs rounded-full flex items-center justify-center">
                  {unseen > 99 ? "99+" : unseen}
                </span>
              )}
            </TabsTrigger>
          </TabsList>

          <TabsContent value="forms" className="animate-fade-in">
            {forms.length === 0 ? (
              <Card className="bg-card border-border border-dashed border-2">
                <CardContent className="flex flex-col items-center justify-center py-16">
                  <div className="h-20 w-20 rounded-full bg-muted flex items-center justify-center mb-6">
                    <FileText className="h-10 w-10 text-muted-foreground" />
                  </div>
                  <h3 className="text-xl font-medium text-foreground mb-2">No forms yet</h3>
                  <p className="text-muted-foreground text-sm mb-6 text-center max-w-sm">
                    Create your first form to start collecting data from your clients
                  </p>
                  <Button
                    onClick={() => navigate("/forms/new")}
                    className="bg-primary hover:bg-primary/90 text-primary-foreground"
                  >
                    <Plus className="h-4 w-4 mr-2" />
                    Create Your First Form
                  </Button>
                </CardContent>
              </Card>
            ) : (
              <div className="grid gap-6 md:grid-cols-2 lg:grid-cols-3">
                {forms.map((form, index) => (
                  <Card
                    key={form.id}
                    className="bg-card border-border hover:border-primary/30 transition-all group hover:-translate-y-1 shadow-sm"
                    style={{ animationDelay: `${index * 50}ms` }}
                  >
                    <CardHeader className="pb-3">
                      <div className="flex items-start justify-between">
                        <div className="flex-1 cursor-pointer" onClick={() => navigate(`/forms/${form.id}`)}>
                          <CardTitle className="text-lg text-foreground group-hover:text-primary transition-colors">
                            {form.name}
                          </CardTitle>
                          {form.description && (
                            <CardDescription className="line-clamp-2 mt-1 text-muted-foreground">
                              {form.description}
                            </CardDescription>
                          )}
                        </div>
                        <AlertDialog onOpenChange={() => setAlsoResponses(false)}>
                          <AlertDialogTrigger asChild>
                            <Button variant="ghost" size="icon" aria-label={`Delete ${form.name}`} className="text-muted-foreground hover:text-destructive hover:bg-destructive/10">
                              <Trash2 className="h-4 w-4" />
                            </Button>
                          </AlertDialogTrigger>
                          <AlertDialogContent>
                            <AlertDialogHeader>
                              <AlertDialogTitle>Delete “{form.name}”?</AlertDialogTitle>
                              <AlertDialogDescription>
                                The form and its link stop working at once. This cannot be undone. People who joined your subscribers stay there.
                              </AlertDialogDescription>
                            </AlertDialogHeader>
                            {!!form.submission_count && (
                              <label className="flex items-start gap-3 text-sm text-foreground">
                                <Checkbox checked={alsoResponses} onCheckedChange={(on) => setAlsoResponses(on === true)} className="mt-0.5" />
                                <span>
                                  Also delete its {form.submission_count === 1 ? "response" : `${form.submission_count.toLocaleString()} responses`}.
                                  Otherwise you can still find them under Responses.
                                </span>
                              </label>
                            )}
                            <AlertDialogFooter>
                              <AlertDialogCancel>Cancel</AlertDialogCancel>
                              <AlertDialogAction onClick={() => handleDelete(form)} className="bg-destructive hover:bg-destructive/90">
                                {alsoResponses ? "Delete form and responses" : "Delete form"}
                              </AlertDialogAction>
                            </AlertDialogFooter>
                          </AlertDialogContent>
                        </AlertDialog>
                      </div>
                    </CardHeader>
                    <CardContent className="space-y-4">
                      <div className="flex items-center gap-2">
                        <Badge variant="secondary" className="bg-muted text-muted-foreground border-border">
                          {getFieldCount(form.fields)} fields
                        </Badge>
                        <Badge className="bg-primary/10 text-primary border-primary/20 hover:bg-primary/20">
                          <Users className="h-3 w-3 mr-1" />
                          {form.submission_count} responses
                        </Badge>
                      </div>

                      {/* Shareable Link */}
                      <div className="bg-muted/30 rounded-xl p-3 border border-border">
                        <div className="flex items-center gap-2 mb-2">
                          <Link2 className="h-4 w-4 text-primary" />
                          <span className="text-xs font-medium text-primary">Share Link</span>
                        </div>
                        <div className="flex items-center gap-2">
                          <Input
                            value={getFormLink(form)}
                            readOnly
                            aria-label={`Link to ${form.name}`}
                            className="text-xs h-8 bg-background border-border text-foreground"
                          />
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-8 shrink-0 border-border text-muted-foreground hover:text-foreground"
                            aria-label={`Copy the link to ${form.name}`}
                            onClick={() => copyFormLink(form)}
                          >
                            <Copy className="h-3 w-3" />
                          </Button>
                          <Button
                            variant="outline"
                            size="sm"
                            className="h-8 shrink-0 border-border text-muted-foreground hover:text-foreground"
                            aria-label={`Open ${form.name}`}
                            onClick={() => window.open(getFormLink(form), '_blank')}
                          >
                            <ExternalLink className="h-3 w-3" />
                          </Button>
                        </div>
                      </div>

                      <div className="flex items-center justify-between text-xs text-muted-foreground">
                        <span className="flex items-center gap-1">
                          <Clock className="h-3 w-3" />
                          {format(new Date(form.created_at), "MMM d, yyyy")}
                        </span>
                        <Button
                          variant="ghost"
                          size="sm"
                          className="gap-1 h-7 text-xs text-muted-foreground hover:text-foreground"
                          onClick={() => navigate(`/forms/${form.id}`)}
                        >
                          <Edit className="h-3 w-3" />
                          Edit
                        </Button>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </TabsContent>

          <TabsContent value="responses" className="animate-fade-in">
            <ResponsesTable refresh={arrivals} />
          </TabsContent>
        </Tabs>
      </div>
    </Layout>
  );
}

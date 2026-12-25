import { useCallback, useEffect, useRef, useState } from "react";
import { format } from "date-fns";
import { Download, Eye, FileText, Inbox, Loader2, Search, Trash2 } from "lucide-react";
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
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { useAuth } from "@/contexts/AuthContext";
import { useToast } from "@/hooks/use-toast";
import { supabase } from "@/integrations/supabase/client";
import { answersTable, findEmail, readAnswers, type Submission } from "@/lib/answers";
import { toCsv } from "@/lib/csv";
import type { FormField } from "@/lib/formStyle";

const PAGE_SIZE = 25;
const EXPORT_CHUNK = 1000;
const ALL = "all";

/** % and _ are wildcards of LIKE, * is one of PostgREST. */
const likePattern = (q: string) => `%${q.replace(/[\\%_]/g, "\\$&").replace(/\*/g, "")}%`;

const message = (error: unknown) => (error as { message?: string } | null)?.message ?? "Please try again.";

/** "Which size? M", "Name: Ann" */
const labelled = ({ label, value }: { label: string; value: string }) => `${label}${/[?:؟？：]\s*$/.test(label) ? "" : ":"} ${value}`;

interface Props {
  /** Only the responses to this form. Without it: all forms, with a filter. */
  formId?: string;
  /** The form's current questions, for responses stored without their own. */
  fields?: FormField[];
  /** Change it to load again, keeping the search and the page. */
  refresh?: number;
}

export function ResponsesTable({ formId, fields, refresh }: Props) {
  const { user } = useAuth();
  const { toast } = useToast();
  const [rows, setRows] = useState<Submission[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(0);
  const [search, setSearch] = useState("");
  const [term, setTerm] = useState("");
  const [forms, setForms] = useState<{ id: string; name: string }[]>([]);
  const [formFilter, setFormFilter] = useState(ALL);
  const [loading, setLoading] = useState(true);
  const [exporting, setExporting] = useState(false);
  const [selected, setSelected] = useState<Submission | null>(null);
  const [toDelete, setToDelete] = useState<Submission | null>(null);
  const requestId = useRef(0); // ignore answers to superseded requests

  const onlyForm = formId ?? (formFilter === ALL ? undefined : formFilter);

  useEffect(() => {
    const timer = setTimeout(() => setTerm(search.trim()), 300);
    return () => clearTimeout(timer);
  }, [search]);
  useEffect(() => setPage(0), [term, onlyForm]);

  useEffect(() => {
    if (formId || !user) return;
    supabase
      .from("custom_forms")
      .select("id, name")
      .eq("user_id", user.id)
      .order("name")
      .then(({ data }) => setForms(data ?? []));
  }, [formId, user]);

  /** Newest first. `id` makes the order exact, or rows of the same moment could be shown twice or never. */
  const query = useCallback(
    async (from: number, to: number) => {
      const run = (column: string) => {
        let q = supabase
          .from("form_submissions")
          .select("*", { count: "exact" })
          .eq("user_id", user!.id)
          .order("created_at", { ascending: false })
          .order("id")
          .range(from, to);
        if (onlyForm) q = q.eq("form_id", onlyForm);
        if (term) q = q.filter(column, "ilike", likePattern(term));
        return q;
      };
      let result = await run("search_text");
      // A database that has not been updated yet can only search the form's name.
      if (result.error && term && (result.error.code === "42703" || result.error.code?.startsWith("PGRST"))) result = await run("form_name");
      if (result.error) throw result.error;
      return { data: (result.data ?? []) as Submission[], count: result.count ?? 0 };
    },
    [user, onlyForm, term],
  );

  const load = useCallback(async () => {
    if (!user) return;
    const id = ++requestId.current;
    setLoading(true);
    try {
      const { data, count } = await query(page * PAGE_SIZE, (page + 1) * PAGE_SIZE - 1);
      if (id !== requestId.current) return;
      setRows(data);
      setTotal(count);
      if (data.length === 0 && count > 0 && page > 0) setPage(Math.ceil(count / PAGE_SIZE) - 1);
    } catch (error) {
      if (id === requestId.current) toast({ title: "Could not load the responses", description: message(error), variant: "destructive" });
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, [user, query, page, toast]);

  useEffect(() => {
    load();
  }, [load, refresh]);

  const answersOf = (s: Submission) => readAnswers(s, fields);

  const fetchAll = async () => {
    const all: Submission[] = [];
    for (let from = 0; ; from += EXPORT_CHUNK) {
      const { data, count } = await query(from, from + EXPORT_CHUNK - 1);
      all.push(...data);
      if (data.length === 0 || all.length >= count) return all;
    }
  };

  const exportCsv = async () => {
    const all = await fetchAll();
    const table = answersTable(all.map(answersOf));
    const csv = toCsv(
      ["Date", "Form", ...table.headers],
      all.map((s, i) => [format(new Date(s.created_at), "yyyy-MM-dd HH:mm"), s.form_name ?? "", ...table.rows[i]]),
    );
    const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8;" }));
    const link = document.createElement("a");
    link.href = url;
    link.download = `boltfy-responses-${format(new Date(), "yyyy-MM-dd")}.csv`;
    link.click();
    URL.revokeObjectURL(url);
    return all.length;
  };

  const exportPdf = async () => {
    const all = await fetchAll();
    const body = all.map((s) => [
      format(new Date(s.created_at), "MMM d, yyyy HH:mm"),
      s.form_name ?? "",
      answersOf(s)
        .filter((a) => a.value)
        .map((a) => labelled(a))
        .join("\n"),
    ]);
    // The PDF library's built-in font has Western European letters only and prints the rest as garbage.
    if (body.flat().some((text) => /[^\n\u0020-\u00ff\u2013\u2014\u2018-\u201e\u2022\u2026\u20ac]/.test(text))) {
      throw new Error("Some answers use letters or symbols the PDF cannot show. Export a CSV instead.");
    }
    // ~400 kB; only fetched when someone actually exports a PDF
    const [{ default: jsPDF }, { default: autoTable }] = await Promise.all([import("jspdf"), import("jspdf-autotable")]);
    const doc = new jsPDF();
    doc.setFontSize(18);
    doc.text("Form responses", 14, 20);
    doc.setFontSize(10);
    doc.setTextColor(100);
    doc.text(`${all.length.toLocaleString("en-US")} responses, ${format(new Date(), "PP p")}`, 14, 27);
    autoTable(doc, {
      startY: 33,
      head: [["Date", "Form", "Answers"]],
      body,
      headStyles: { fillColor: [99, 102, 241], textColor: 255 },
      columnStyles: { 0: { cellWidth: 32 }, 1: { cellWidth: 38 } },
      styles: { fontSize: 9, overflow: "linebreak" },
      margin: { left: 14, right: 14 },
    });
    doc.save(`boltfy-responses-${format(new Date(), "yyyy-MM-dd")}.pdf`);
    return all.length;
  };

  const runExport = async (make: () => Promise<number>) => {
    setExporting(true);
    try {
      const count = await make();
      toast({ title: "Exported", description: `${count.toLocaleString()} response${count === 1 ? "" : "s"} downloaded.` });
    } catch (error) {
      toast({ title: "Export failed", description: message(error), variant: "destructive" });
    } finally {
      setExporting(false);
    }
  };

  const handleDelete = async () => {
    if (!toDelete) return;
    const { data, error } = await supabase.from("form_submissions").delete().eq("id", toDelete.id).select("id");
    setToDelete(null);
    if (error || !data?.length) {
      toast({ title: "Could not delete", description: message(error), variant: "destructive" });
      return;
    }
    toast({ title: "Response deleted" });
    load();
  };

  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const filtered = !!term || (!formId && formFilter !== ALL);

  return (
    <Card>
      <CardHeader className="border-b border-border/50 pb-4">
        <div className="flex flex-col gap-3 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex flex-1 flex-col gap-3 sm:flex-row">
            <div className="relative w-full sm:max-w-xs">
              <Search className="absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                className="pl-10"
                placeholder="Search the answers..."
                aria-label="Search the answers"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
              />
            </div>
            {!formId && (
              <Select value={formFilter} onValueChange={setFormFilter}>
                <SelectTrigger className="w-full sm:w-[200px]" aria-label="Filter by form">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value={ALL}>All forms</SelectItem>
                  {forms.map((f) => (
                    <SelectItem key={f.id} value={f.id}>
                      {f.name}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>
          <div className="flex gap-2">
            <Button variant="outline" className="gap-2" disabled={exporting || total === 0} onClick={() => runExport(exportCsv)}>
              {exporting ? <Loader2 className="h-4 w-4 animate-spin" /> : <Download className="h-4 w-4" />} CSV
            </Button>
            <Button variant="outline" className="gap-2" disabled={exporting || total === 0} onClick={() => runExport(exportPdf)}>
              <FileText className="h-4 w-4" /> PDF
            </Button>
          </div>
        </div>
      </CardHeader>
      <CardContent className="p-0">
        {loading && rows.length === 0 ? (
          <div className="flex justify-center p-16" role="status" aria-label="Loading responses">
            <Loader2 className="h-8 w-8 animate-spin text-primary" />
          </div>
        ) : rows.length === 0 ? (
          <div className="flex flex-col items-center gap-3 p-16 text-center">
            <Inbox className="h-10 w-10 text-muted-foreground" />
            <h3 className="text-lg font-semibold">{filtered ? "No matches" : "No responses yet"}</h3>
            <p className="max-w-sm text-muted-foreground">
              {filtered ? "Try a different search or filter." : "Share your form. What people answer appears here."}
            </p>
          </div>
        ) : (
          <div className={loading ? "opacity-60 transition-opacity" : "transition-opacity"}>
            <div className="overflow-x-auto">
              <Table>
                <TableHeader className="bg-muted/30">
                  <TableRow>
                    <TableHead className="w-[150px]">Date</TableHead>
                    {!formId && <TableHead>Form</TableHead>}
                    <TableHead className="min-w-[180px]">Email</TableHead>
                    <TableHead className="min-w-[220px]">Answers</TableHead>
                    <TableHead className="w-[100px]" />
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {rows.map((s) => {
                    const answers = answersOf(s);
                    const email = findEmail(answers);
                    const summary = answers.filter((a) => a.value && a.value !== email).map((a) => labelled(a));
                    return (
                      <TableRow key={s.id}>
                        <TableCell className="whitespace-nowrap text-muted-foreground">
                          {format(new Date(s.created_at), "MMM d, yyyy HH:mm")}
                        </TableCell>
                        {!formId && (
                          <TableCell>
                            <Badge variant="secondary" className="font-normal">
                              {s.form_name ?? "Deleted form"}
                            </Badge>
                          </TableCell>
                        )}
                        <TableCell className="font-medium">{email ?? "—"}</TableCell>
                        <TableCell className="max-w-[360px] truncate text-muted-foreground">{summary.join(" · ") || "—"}</TableCell>
                        <TableCell>
                          <div className="flex justify-end">
                            <Button variant="ghost" size="icon" aria-label="View response" onClick={() => setSelected(s)}>
                              <Eye className="h-4 w-4" />
                            </Button>
                            <Button variant="ghost" size="icon" aria-label="Delete response" onClick={() => setToDelete(s)}>
                              <Trash2 className="h-4 w-4 text-muted-foreground" />
                            </Button>
                          </div>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </div>
            <div className="flex items-center justify-between gap-4 border-t border-border/50 px-4 py-3 text-sm text-muted-foreground">
              <span>
                {(page * PAGE_SIZE + 1).toLocaleString()}–{Math.min((page + 1) * PAGE_SIZE, total).toLocaleString()} of {total.toLocaleString()}
              </span>
              <div className="flex items-center gap-2">
                <Button variant="outline" size="sm" disabled={page === 0 || loading} onClick={() => setPage((p) => p - 1)}>
                  Previous
                </Button>
                <span>
                  Page {page + 1} / {pageCount}
                </span>
                <Button variant="outline" size="sm" disabled={page + 1 >= pageCount || loading} onClick={() => setPage((p) => p + 1)}>
                  Next
                </Button>
              </div>
            </div>
          </div>
        )}
      </CardContent>

      <Dialog open={!!selected} onOpenChange={(open) => !open && setSelected(null)}>
        <DialogContent className="max-w-2xl">
          <DialogHeader>
            <DialogTitle>{selected?.form_name ?? "Response"}</DialogTitle>
            <DialogDescription>{selected && format(new Date(selected.created_at), "PPP p")}</DialogDescription>
          </DialogHeader>
          <dl className="max-h-[60vh] space-y-3 overflow-y-auto">
            {selected &&
              answersOf(selected).map((a) => (
                <div key={a.id} className="rounded-lg border border-border/50 bg-muted/30 p-4">
                  <dt className="text-xs font-semibold text-muted-foreground">{a.label}</dt>
                  <dd className="mt-1 whitespace-pre-wrap break-words font-medium">{a.value || "—"}</dd>
                </div>
              ))}
          </dl>
        </DialogContent>
      </Dialog>

      <AlertDialog open={!!toDelete} onOpenChange={(open) => !open && setToDelete(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Delete this response?</AlertDialogTitle>
            <AlertDialogDescription>
              The answers are gone for good. If this person also joined your mailing list, they stay on it: remove them under Subscribers.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction className="bg-destructive hover:bg-destructive/90" onClick={handleDelete}>
              Delete
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

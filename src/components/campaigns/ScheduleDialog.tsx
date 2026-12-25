import { useEffect, useState } from "react";
import { format } from "date-fns";
import { Button } from "@/components/ui/button";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";

const INPUT_FORMAT = "yyyy-MM-dd'T'HH:mm"; // what <input type="datetime-local"> reads and writes, in local time

interface Props {
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSchedule: (at: Date) => void;
}

export function ScheduleDialog({ open, onOpenChange, onSchedule }: Props) {
  const [value, setValue] = useState("");

  // Suggest tomorrow at 9:00.
  useEffect(() => {
    if (!open) return;
    const d = new Date();
    d.setDate(d.getDate() + 1);
    d.setHours(9, 0, 0, 0);
    setValue(format(d, INPUT_FORMAT));
  }, [open]);

  const at = value ? new Date(value) : null;
  const valid = !!at && !Number.isNaN(at.getTime()) && at.getTime() > Date.now();

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>Send later</DialogTitle>
          <DialogDescription>
            It goes to everybody who is an active subscriber at that moment. You can cancel it until then.
          </DialogDescription>
        </DialogHeader>
        <div className="space-y-2">
          <Label htmlFor="schedule-at">Date and time</Label>
          <Input
            id="schedule-at"
            type="datetime-local"
            value={value}
            min={format(new Date(), INPUT_FORMAT)}
            onChange={(e) => setValue(e.target.value)}
          />
          <p className="text-xs text-muted-foreground">
            {value && !valid ? "Choose a time in the future." : `Your time zone: ${Intl.DateTimeFormat().resolvedOptions().timeZone}`}
          </p>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>
            Cancel
          </Button>
          <Button disabled={!valid} onClick={() => at && onSchedule(at)}>
            Schedule
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

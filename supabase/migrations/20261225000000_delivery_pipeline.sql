-- =====================================================
-- DELIVERY PIPELINE, OPT-OUT MEMORY, DOUBLE OPT-IN
-- =====================================================
-- Each point below was reproduced against the previous version first:
--
--   1. A campaign had no record of who had received it. Retrying recomputed
--      the audience, so an unsubscribe in between shifted every batch: some
--      people were skipped for good, and a retry more than 24 hours later
--      (when the provider forgets its idempotency keys) mailed everybody a
--      second time. One malformed address made the provider refuse the 99
--      people that shared its batch, and the campaign was still marked "sent",
--      which made the rest unreachable.
--      -> campaign_recipients: one row per person per campaign.
--   2. A visitor's submission was thrown away when the form owner's list was
--      full.
--   3. Deleting somebody who had unsubscribed and importing them again made
--      them active: the opt-out was forgotten.
--   4. Somebody who had unsubscribed could never come back, although the
--      form told them "You've been added to our list!".
--   5. Legal addresses such as o'brien@example.com were refused silently.
--   6. "Required" was only enforced in the visitor's browser.
--   7. Responses were stored by field id only, so renaming or removing a
--      question made old answers unreadable.
--
-- New: scheduled campaigns, bounce/complaint handling, double opt-in.
-- =====================================================

-- ---------------------------------------------------
-- 1. E-mail addresses
-- ---------------------------------------------------
-- What the provider will accept: RFC 5321 lengths, no leading, trailing or
-- doubled dots. Used for new addresses and when a campaign is queued.
CREATE OR REPLACE FUNCTION public.is_deliverable_email(p_email TEXT)
RETURNS BOOLEAN
LANGUAGE sql
IMMUTABLE
PARALLEL SAFE
SET search_path = ''
AS $$
  SELECT p_email IS NOT NULL
     AND length(p_email) <= 254
     AND length(split_part(p_email, '@', 1)) <= 64
     AND p_email ~* '^[a-z0-9!#$%&''*+/=?^_`{|}~-]+(\.[a-z0-9!#$%&''*+/=?^_`{|}~-]+)*@([a-z0-9]([a-z0-9-]*[a-z0-9])?\.)+[a-z]([a-z0-9-]*[a-z0-9])$';
$$;

-- The table constraints stay looser on purpose. They are checked on every
-- UPDATE, so a stricter rule would stop an old "a..b@example.com" row from
-- being unsubscribed. Both are supersets of the previous rule.
ALTER TABLE public.subscribers DROP CONSTRAINT IF EXISTS valid_email;
ALTER TABLE public.subscribers
  ADD CONSTRAINT valid_email
  CHECK (email ~* '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z][a-z0-9-]*[a-z0-9]$');

ALTER TABLE public.user_settings DROP CONSTRAINT IF EXISTS user_settings_reply_to_email_check;
ALTER TABLE public.user_settings
  ADD CONSTRAINT user_settings_reply_to_email_check
  CHECK (
    reply_to_email IS NULL OR
    (char_length(reply_to_email) <= 254 AND reply_to_email ~* '^[a-z0-9.!#$%&''*+/=?^_`{|}~-]+@[a-z0-9.-]+\.[a-z][a-z0-9-]*[a-z0-9]$')
  );

-- ---------------------------------------------------
-- 2. Subscriber limit: count once per statement
-- ---------------------------------------------------
-- The row-level trigger counted the whole list again for every imported row,
-- and also fired for people who were already on it.
CREATE OR REPLACE FUNCTION public.check_subscriber_limit()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
DECLARE
  max_limit CONSTANT INTEGER := 10000;
BEGIN
  IF EXISTS (
    SELECT 1
    FROM (SELECT DISTINCT user_id FROM new_rows WHERE user_id IS NOT NULL) AS n
    WHERE (SELECT count(*) FROM public.subscribers s WHERE s.user_id = n.user_id) > max_limit
  ) THEN
    RAISE EXCEPTION 'Subscriber limit reached: an account can hold 10,000 subscribers.'
      USING ERRCODE = 'BF001';
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS enforce_subscriber_limit ON public.subscribers;
CREATE TRIGGER enforce_subscriber_limit
  AFTER INSERT ON public.subscribers
  REFERENCING NEW TABLE AS new_rows
  FOR EACH STATEMENT EXECUTE FUNCTION public.check_subscriber_limit();

-- ---------------------------------------------------
-- 3. Subscriber states and opt-out memory
-- ---------------------------------------------------
ALTER TABLE public.subscribers DROP CONSTRAINT IF EXISTS subscribers_status_check;
ALTER TABLE public.subscribers
  ADD CONSTRAINT subscribers_status_check
  CHECK (status IN ('active', 'pending', 'unsubscribed', 'bounced', 'complained'));

-- Deleting a subscriber must not delete the fact that they opted out. Only a
-- fingerprint is kept, not the address itself. No policies: the API roles
-- cannot see this table.
CREATE TABLE IF NOT EXISTS public.opt_outs (
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  email_hash TEXT NOT NULL,
  reason TEXT NOT NULL CHECK (reason IN ('unsubscribed', 'bounced', 'complained')),
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  PRIMARY KEY (user_id, email_hash)
);
ALTER TABLE public.opt_outs ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.opt_outs FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.email_fingerprint(p_user_id UUID, p_email TEXT)
RETURNS TEXT
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT encode(sha256(convert_to(p_user_id::text || ':' || lower(btrim(p_email)), 'UTF8')), 'hex');
$$;

-- Runs after normalize_subscriber_email (triggers fire in name order).
CREATE OR REPLACE FUNCTION public.restore_opt_out()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_reason TEXT;
BEGIN
  IF NEW.user_id IS NOT NULL AND NEW.status IN ('active', 'pending') THEN
    SELECT reason INTO v_reason FROM public.opt_outs
    WHERE user_id = NEW.user_id AND email_hash = public.email_fingerprint(NEW.user_id, NEW.email);
    IF FOUND THEN NEW.status := v_reason; END IF;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS restore_opt_out ON public.subscribers;
CREATE TRIGGER restore_opt_out
  BEFORE INSERT ON public.subscribers
  FOR EACH ROW EXECUTE FUNCTION public.restore_opt_out();

CREATE OR REPLACE FUNCTION public.remember_opt_out()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    -- Not while the whole account is being deleted (rows are cascading).
    IF OLD.status IN ('unsubscribed', 'bounced', 'complained')
       AND EXISTS (SELECT 1 FROM auth.users WHERE id = OLD.user_id) THEN
      INSERT INTO public.opt_outs (user_id, email_hash, reason)
      VALUES (OLD.user_id, public.email_fingerprint(OLD.user_id, OLD.email), OLD.status)
      ON CONFLICT (user_id, email_hash) DO UPDATE SET reason = EXCLUDED.reason;
    END IF;
    RETURN OLD;
  END IF;

  -- Active again (they confirmed, or the owner says they asked): forget it.
  IF NEW.status = 'active' AND OLD.status IN ('unsubscribed', 'bounced', 'complained') AND NEW.user_id IS NOT NULL THEN
    DELETE FROM public.opt_outs
    WHERE user_id = NEW.user_id AND email_hash = public.email_fingerprint(NEW.user_id, NEW.email);
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS remember_opt_out ON public.subscribers;
CREATE TRIGGER remember_opt_out
  AFTER DELETE OR UPDATE OF status ON public.subscribers
  FOR EACH ROW EXECUTE FUNCTION public.remember_opt_out();

-- ---------------------------------------------------
-- 4. Responses keep the questions they answered
-- ---------------------------------------------------
-- [{ "id", "label", "type" }] in form order, only for questions with an answer.
ALTER TABLE public.form_submissions ADD COLUMN IF NOT EXISTS fields JSONB;

CREATE OR REPLACE FUNCTION public.answered_fields(p_fields JSONB, p_metadata JSONB)
RETURNS JSONB
LANGUAGE sql
IMMUTABLE
SET search_path = ''
AS $$
  SELECT COALESCE(
    jsonb_agg(
      jsonb_build_object('id', f.value->>'id', 'label', COALESCE(NULLIF(f.value->>'label', ''), f.value->>'id'), 'type', f.value->>'type')
      ORDER BY f.ordinality
    ),
    '[]'::jsonb)
  FROM jsonb_array_elements(CASE WHEN jsonb_typeof(p_fields) = 'array' THEN p_fields ELSE '[]'::jsonb END)
       WITH ORDINALITY AS f(value, ordinality)
  WHERE jsonb_typeof(f.value) = 'object'
    AND CASE WHEN jsonb_typeof(p_metadata) = 'object' THEN p_metadata ? (f.value->>'id') ELSE false END;
$$;

CREATE OR REPLACE FUNCTION public.snapshot_submission_fields()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  IF NEW.form_id IS NOT NULL THEN
    SELECT public.answered_fields(f.fields, NEW.metadata) INTO NEW.fields
    FROM public.custom_forms f WHERE f.id = NEW.form_id;
  END IF;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS snapshot_submission_fields ON public.form_submissions;
CREATE TRIGGER snapshot_submission_fields
  BEFORE INSERT ON public.form_submissions
  FOR EACH ROW EXECUTE FUNCTION public.snapshot_submission_fields();

-- Existing responses: the current labels are the best information there is.
UPDATE public.form_submissions s
SET fields = public.answered_fields(f.fields, s.metadata)
FROM public.custom_forms f
WHERE f.id = s.form_id AND s.fields IS NULL;

-- Everything somebody answered, as one text. PostgREST treats a function of a
-- row as a column, so the dashboard can filter on it: before, it searched only
-- the 1000 newest responses, and only their email address. Runs with the
-- caller's rights: row level security decides which rows it ever sees.
CREATE OR REPLACE FUNCTION public.search_text(public.form_submissions)
RETURNS TEXT
LANGUAGE sql
STABLE
SET search_path = ''
AS $$
  SELECT concat_ws(' ', $1.form_name, (
    SELECT string_agg(a.value, ' ')
    FROM jsonb_each_text(CASE WHEN jsonb_typeof($1.metadata) = 'object' THEN $1.metadata ELSE '{}'::jsonb END) AS a
  ));
$$;
REVOKE ALL ON FUNCTION public.search_text(public.form_submissions) FROM PUBLIC, anon;
GRANT EXECUTE ON FUNCTION public.search_text(public.form_submissions) TO authenticated;

-- An account could store a "response" under somebody else's form and have its
-- text mailed to that form's owner, past the per-form flood guard.
DROP POLICY IF EXISTS "Users can insert own submissions" ON public.form_submissions;
CREATE POLICY "Users can insert own submissions" ON public.form_submissions
  FOR INSERT WITH CHECK (
    auth.uid() = user_id
    AND (form_id IS NULL OR EXISTS (
      SELECT 1 FROM public.custom_forms f WHERE f.id = form_id AND f.user_id = auth.uid()
    ))
  );

-- ---------------------------------------------------
-- 5. Submitting a form
-- ---------------------------------------------------
-- A confirmation request: "you asked to join, click to confirm". Used by
-- forms with double opt-in, and for anybody who had opted out before (a
-- stranger typing their address must not be able to re-enrol them).
CREATE TABLE IF NOT EXISTS public.subscription_confirmations (
  token UUID NOT NULL PRIMARY KEY DEFAULT gen_random_uuid(),
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subscriber_id UUID NOT NULL REFERENCES public.subscribers(id) ON DELETE CASCADE,
  submission_id UUID UNIQUE REFERENCES public.form_submissions(id) ON DELETE SET NULL,
  email TEXT NOT NULL,
  created_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now(),
  sent_at TIMESTAMP WITH TIME ZONE,
  confirmed_at TIMESTAMP WITH TIME ZONE
);
ALTER TABLE public.subscription_confirmations ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.subscription_confirmations FROM anon, authenticated;
CREATE INDEX IF NOT EXISTS idx_confirmations_email_sent ON public.subscription_confirmations(email, sent_at);
CREATE INDEX IF NOT EXISTS idx_confirmations_user_sent ON public.subscription_confirmations(user_id, sent_at);
CREATE INDEX IF NOT EXISTS idx_confirmations_subscriber ON public.subscription_confirmations(subscriber_id);

-- Returns { submission_id, subscription }, where subscription is
--   null          this submission does not involve the mailing list
--   'subscribed'  the address joins the list
--   'confirm'     the visitor has to confirm by email (double opt-in form)
--   'invalid_email'  not added: what they typed is not an address
-- It depends only on the form and on what was typed, never on whether the
-- address was already known: that must not be readable from outside.
CREATE OR REPLACE FUNCTION public.submit_form(
  p_form_id UUID,
  p_metadata JSONB,
  p_subscriber_name TEXT DEFAULT NULL
)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_form public.custom_forms%ROWTYPE;
  v_fields JSONB;
  v_field JSONB;
  v_clean JSONB;
  v_value JSONB;
  v_email TEXT;
  v_name TEXT;
  v_submission_id UUID;
  v_double BOOLEAN;
  v_subscription TEXT;
  v_subscriber_id UUID;
  v_status TEXT;
BEGIN
  SELECT * INTO v_form FROM public.custom_forms WHERE id = p_form_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'This form no longer exists.';
  END IF;

  IF p_metadata IS NULL OR jsonb_typeof(p_metadata) <> 'object' THEN
    RAISE EXCEPTION 'Invalid submission.';
  END IF;
  IF octet_length(p_metadata::text) > 50000 THEN
    RAISE EXCEPTION 'Your submission is too large.';
  END IF;

  -- Per-form flood guard (the client-side honeypot is trivially bypassed
  -- by calling this RPC directly).
  IF (SELECT count(*) FROM public.form_submissions
      WHERE form_id = p_form_id AND created_at > now() - interval '1 minute') >= 60 THEN
    RAISE EXCEPTION 'This form is receiving too many responses right now. Please try again in a minute.';
  END IF;

  v_fields := CASE WHEN jsonb_typeof(v_form.fields) = 'array' THEN v_form.fields ELSE '[]'::jsonb END;

  -- Keep only keys that are real field ids of this form.
  SELECT COALESCE(jsonb_object_agg(e.key, e.value), '{}'::jsonb) INTO v_clean
  FROM jsonb_each(p_metadata) AS e
  WHERE e.key IN (SELECT fld->>'id' FROM jsonb_array_elements(v_fields) AS fld);

  IF v_clean = '{}'::jsonb THEN
    RAISE EXCEPTION 'Your submission is empty.';
  END IF;

  -- Every question type has a single text, number or yes/no answer.
  IF EXISTS (SELECT 1 FROM jsonb_each(v_clean) AS e WHERE jsonb_typeof(e.value) IN ('object', 'array')) THEN
    RAISE EXCEPTION 'Invalid submission.';
  END IF;

  FOR v_field IN SELECT fld FROM jsonb_array_elements(v_fields) AS fld LOOP
    CONTINUE WHEN (v_field->'required') IS DISTINCT FROM 'true'::jsonb;
    v_value := v_clean->(v_field->>'id');
    IF v_value IS NULL OR v_value = 'null'::jsonb OR v_value = 'false'::jsonb
       OR btrim(v_clean->>(v_field->>'id')) = '' THEN
      RAISE EXCEPTION 'Please fill in "%". If you cannot see that question, reload the page.',
        left(COALESCE(NULLIF(v_field->>'label', ''), 'the required fields'), 100);
    END IF;
  END LOOP;

  -- Newsletter signup: decided by the form, address taken from its email field.
  IF (v_form.settings->'style'->'isSubscriberForm') = 'true'::jsonb THEN
    SELECT btrim(lower(v_clean->>(fld->>'id'))) INTO v_email
    FROM jsonb_array_elements(v_fields) WITH ORDINALITY AS f(fld, ord)
    WHERE fld->>'type' = 'email'
      AND btrim(COALESCE(v_clean->>(fld->>'id'), '')) <> ''
    ORDER BY ord
    LIMIT 1;

    -- A malformed address must not cost the visitor their submission: the
    -- answers are saved, and the page tells them they were not added.
    IF v_email IS NOT NULL AND NOT public.is_deliverable_email(v_email) THEN
      v_email := NULL;
      v_subscription := 'invalid_email';
    END IF;
  END IF;

  INSERT INTO public.form_submissions (form_id, form_name, metadata, user_id)
  VALUES (p_form_id, v_form.name, v_clean, v_form.user_id)
  RETURNING id INTO v_submission_id;

  IF v_email IS NOT NULL THEN
    v_double := (v_form.settings->'style'->'doubleOptIn') IS NOT DISTINCT FROM 'true'::jsonb;
    v_name := COALESCE(NULLIF(left(btrim(COALESCE(p_subscriber_name, '')), 200), ''), split_part(v_email, '@', 1));
    v_subscription := CASE WHEN v_double THEN 'confirm' ELSE 'subscribed' END;

    BEGIN
      -- restore_opt_out may turn the status into 'unsubscribed' etc.
      INSERT INTO public.subscribers (email, name, status, user_id, source)
      VALUES (v_email, v_name, CASE WHEN v_double THEN 'pending' ELSE 'active' END, v_form.user_id,
              'Form: ' || left(COALESCE(v_form.name, 'Untitled'), 100))
      ON CONFLICT (user_id, email) DO NOTHING;
    EXCEPTION WHEN SQLSTATE 'BF001' THEN
      -- The owner's list is full. The visitor's answers are saved all the same.
      v_subscription := NULL;
    END;

    IF v_subscription IS NOT NULL THEN
      SELECT id, status INTO v_subscriber_id, v_status
      FROM public.subscribers WHERE user_id = v_form.user_id AND email = v_email;

      IF v_status = 'pending' AND NOT v_double THEN
        -- Started on a double opt-in form, now joining through a plain one.
        UPDATE public.subscribers SET status = 'active' WHERE id = v_subscriber_id;
      ELSIF v_status <> 'active' THEN
        INSERT INTO public.subscription_confirmations (user_id, subscriber_id, submission_id, email)
        VALUES (v_form.user_id, v_subscriber_id, v_submission_id, v_email);
      END IF;
    END IF;
  END IF;

  RETURN jsonb_build_object('submission_id', v_submission_id, 'subscription', v_subscription);
END;
$$;

REVOKE ALL ON FUNCTION public.submit_form(UUID, JSONB, TEXT) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.submit_form(UUID, JSONB, TEXT) TO anon, authenticated;

-- Same signature as before, for browsers that still run the previous version.
CREATE OR REPLACE FUNCTION public.submit_public_form(
  p_form_id UUID,
  p_metadata JSONB,
  p_add_subscriber BOOLEAN DEFAULT false,
  p_subscriber_email TEXT DEFAULT NULL,
  p_subscriber_name TEXT DEFAULT NULL
)
RETURNS UUID
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT (public.submit_form(p_form_id, p_metadata, p_subscriber_name)->>'submission_id')::uuid;
$$;

GRANT EXECUTE ON FUNCTION public.submit_public_form(UUID, JSONB, BOOLEAN, TEXT, TEXT) TO anon, authenticated;

-- Called by the edge function right after a submission: hands out the
-- confirmation email to send, at most once, or nothing. The caps stop
-- strangers from using forms to flood somebody's inbox.
CREATE OR REPLACE FUNCTION public.claim_confirmation(p_submission_id UUID)
RETURNS TABLE (token UUID, email TEXT, owner_id UUID, form_name TEXT)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_row public.subscription_confirmations%ROWTYPE;
BEGIN
  SELECT c.* INTO v_row FROM public.subscription_confirmations c
  WHERE c.submission_id = p_submission_id AND c.sent_at IS NULL AND c.created_at > now() - interval '10 minutes'
  FOR UPDATE;
  IF NOT FOUND THEN RETURN; END IF;

  IF (SELECT count(*) FROM public.subscription_confirmations c
      WHERE c.email = v_row.email AND c.sent_at > now() - interval '24 hours') >= 3
     OR (SELECT count(*) FROM public.subscription_confirmations c
         WHERE c.user_id = v_row.user_id AND c.sent_at > now() - interval '1 hour') >= 500 THEN
    RETURN;
  END IF;

  UPDATE public.subscription_confirmations c SET sent_at = now() WHERE c.token = v_row.token;
  RETURN QUERY
    SELECT v_row.token, v_row.email, v_row.user_id, s.form_name
    FROM public.form_submissions s WHERE s.id = p_submission_id;
END;
$$;

-- The link in that email. Only the first use changes anything: opening an old
-- mail again must not re-enrol somebody who has unsubscribed since.
CREATE OR REPLACE FUNCTION public.confirm_subscription(p_token UUID)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_row public.subscription_confirmations%ROWTYPE;
  v_sender TEXT;
BEGIN
  SELECT * INTO v_row FROM public.subscription_confirmations WHERE token = p_token FOR UPDATE;
  IF NOT FOUND OR (v_row.confirmed_at IS NULL AND v_row.created_at < now() - interval '7 days') THEN
    RETURN jsonb_build_object('ok', false);
  END IF;

  IF v_row.confirmed_at IS NULL THEN
    UPDATE public.subscription_confirmations SET confirmed_at = now() WHERE token = p_token;
    UPDATE public.subscribers SET status = 'active' WHERE id = v_row.subscriber_id AND status <> 'active';
  END IF;

  SELECT NULLIF(btrim(sender_name), '') INTO v_sender FROM public.user_settings WHERE user_id = v_row.user_id;
  RETURN jsonb_build_object('ok', true, 'sender', v_sender);
END;
$$;

REVOKE ALL ON FUNCTION public.confirm_subscription(UUID) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION public.confirm_subscription(UUID) TO anon, authenticated;

-- ---------------------------------------------------
-- 6. Campaigns
-- ---------------------------------------------------
-- processing_until: a worker is busy with this campaign until then.
-- bounce_warning:   it was stopped once because of dead addresses.
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS processing_until TIMESTAMP WITH TIME ZONE;
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS bounce_warning BOOLEAN NOT NULL DEFAULT false;
-- stop_reason:      the provider stopped sending. The campaign ends with this
--                   reason as soon as it is known who got the email.
ALTER TABLE public.campaigns ADD COLUMN IF NOT EXISTS stop_reason TEXT;
CREATE INDEX IF NOT EXISTS idx_campaigns_due ON public.campaigns(status, scheduled_for)
  WHERE status IN ('scheduled', 'sending');

-- Every update copied the whole email into the audit log twice. Log the
-- changes that mean something, not each progress counter.
DROP TRIGGER IF EXISTS audit_campaigns ON public.campaigns;
CREATE TRIGGER audit_campaigns
  AFTER INSERT OR DELETE ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public.audit_trigger_function();
DROP TRIGGER IF EXISTS audit_campaign_changes ON public.campaigns;
CREATE TRIGGER audit_campaign_changes
  AFTER UPDATE ON public.campaigns
  FOR EACH ROW
  WHEN ((OLD.subject, OLD.content, OLD.status, OLD.scheduled_for)
        IS DISTINCT FROM (NEW.subject, NEW.content, NEW.status, NEW.scheduled_for))
  EXECUTE FUNCTION public.audit_trigger_function();

-- Delivery state belongs to the server. Without this an account could flip a
-- campaign to "sent", or change its text halfway through a send.
CREATE OR REPLACE FUNCTION public.guard_campaign()
RETURNS TRIGGER
LANGUAGE plpgsql
SET search_path = public
AS $$
BEGIN
  -- SECURITY DEFINER functions and the service role are not API users.
  IF current_user NOT IN ('anon', 'authenticated') THEN RETURN NEW; END IF;

  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'The status of a campaign is managed by the server.';
    END IF;
    NEW.recipients_count := 0;
    NEW.failed_count := 0;
    NEW.last_error := NULL;
    NEW.sent_at := NULL;
    NEW.scheduled_for := NULL;
    NEW.processing_until := NULL;
    NEW.bounce_warning := false;
    NEW.stop_reason := NULL;
    RETURN NEW;
  END IF;

  IF NEW.status IS DISTINCT FROM OLD.status THEN
    RAISE EXCEPTION 'The status of a campaign is managed by the server.';
  END IF;
  IF OLD.status IN ('sending', 'sent')
     AND (NEW.subject, NEW.content) IS DISTINCT FROM (OLD.subject, OLD.content) THEN
    RAISE EXCEPTION 'This campaign is already being sent and can no longer be edited.';
  END IF;
  NEW.user_id := OLD.user_id;
  NEW.recipients_count := OLD.recipients_count;
  NEW.failed_count := OLD.failed_count;
  NEW.last_error := OLD.last_error;
  NEW.sent_at := OLD.sent_at;
  NEW.scheduled_for := OLD.scheduled_for;
  NEW.processing_until := OLD.processing_until;
  NEW.bounce_warning := OLD.bounce_warning;
  NEW.stop_reason := OLD.stop_reason;
  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS guard_campaign ON public.campaigns;
CREATE TRIGGER guard_campaign
  BEFORE INSERT OR UPDATE ON public.campaigns
  FOR EACH ROW EXECUTE FUNCTION public.guard_campaign();

-- One row per person per campaign.
--   queued     not handed to the provider yet
--   sending    part of a request whose outcome is not recorded yet
--   sent       accepted by the provider
--   delivered / bounced / complained   reported by the provider's webhook
--   failed     refused by the provider, or never confirmed
--   skipped    left the list before their turn came
CREATE TABLE IF NOT EXISTS public.campaign_recipients (
  id UUID NOT NULL DEFAULT gen_random_uuid() PRIMARY KEY,
  campaign_id UUID NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES auth.users(id) ON DELETE CASCADE,
  subscriber_id UUID REFERENCES public.subscribers(id) ON DELETE SET NULL,
  email TEXT,
  status TEXT NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'sending', 'sent', 'delivered', 'bounced', 'complained', 'failed', 'skipped')),
  batch_id UUID,
  batch_started_at TIMESTAMP WITH TIME ZONE,
  lease_until TIMESTAMP WITH TIME ZONE,
  provider_id TEXT,
  error TEXT,
  sent_at TIMESTAMP WITH TIME ZONE,
  delivered_at TIMESTAMP WITH TIME ZONE,
  opened_at TIMESTAMP WITH TIME ZONE,
  clicked_at TIMESTAMP WITH TIME ZONE,
  confirmed_at TIMESTAMP WITH TIME ZONE, -- the provider has reported what became of it
  checked_at TIMESTAMP WITH TIME ZONE,   -- when we last had to ask
  UNIQUE (campaign_id, email)
);
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_status ON public.campaign_recipients(campaign_id, status);
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_batch ON public.campaign_recipients(batch_id) WHERE batch_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_provider ON public.campaign_recipients(provider_id) WHERE provider_id IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_unconfirmed ON public.campaign_recipients(sent_at)
  WHERE status = 'sent' AND confirmed_at IS NULL;
-- "accepted, but without an id": found by address when a report arrives
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_no_id ON public.campaign_recipients(email)
  WHERE provider_id IS NULL AND status IN ('sending', 'sent');
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_subscriber ON public.campaign_recipients(subscriber_id);
CREATE INDEX IF NOT EXISTS idx_campaign_recipients_user ON public.campaign_recipients(user_id);

ALTER TABLE public.campaign_recipients ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.campaign_recipients FROM anon, authenticated;
GRANT SELECT ON public.campaign_recipients TO authenticated;
DROP POLICY IF EXISTS "Users can view own campaign recipients" ON public.campaign_recipients;
CREATE POLICY "Users can view own campaign recipients" ON public.campaign_recipients
  FOR SELECT USING (auth.uid() = user_id);

-- Deleting a subscriber removes their address from past campaigns too; the
-- anonymous row stays so the campaign's numbers remain true.
CREATE OR REPLACE FUNCTION public.forget_recipient()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.campaign_recipients
  SET email = NULL,
      subscriber_id = NULL,
      status = CASE WHEN status = 'queued' THEN 'skipped' ELSE status END
  WHERE subscriber_id = OLD.id;
  RETURN OLD;
END;
$$;

DROP TRIGGER IF EXISTS forget_recipient ON public.subscribers;
CREATE TRIGGER forget_recipient
  BEFORE DELETE ON public.subscribers
  FOR EACH ROW EXECUTE FUNCTION public.forget_recipient();

-- ---------------------------------------------------
-- 7. The sending worker (service role only)
-- ---------------------------------------------------
-- Start or continue a campaign. The audience is fixed the first time, so
-- continuing after an interruption never recomputes it. p_due_only is for the
-- cron job: its owner may have cancelled a scheduled campaign a second ago.
CREATE OR REPLACE FUNCTION public.queue_campaign(p_campaign_id UUID, p_user_id UUID, p_due_only BOOLEAN DEFAULT false)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c public.campaigns%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.campaigns WHERE id = p_campaign_id AND user_id = p_user_id FOR UPDATE;
  IF NOT FOUND THEN
    RETURN jsonb_build_object('error', 'Campaign not found.', 'http', 404);
  END IF;
  IF p_due_only AND NOT (c.status = 'sending' OR (c.status = 'scheduled' AND c.scheduled_for <= now())) THEN
    RETURN jsonb_build_object('error', 'This campaign is no longer due.', 'http', 410);
  END IF;
  IF c.status = 'sent' THEN
    RETURN jsonb_build_object('error', 'This campaign has already been sent.', 'http', 409);
  END IF;
  IF btrim(COALESCE(c.subject, '')) = '' OR btrim(COALESCE(c.content, '')) = '' THEN
    RETURN jsonb_build_object('error', 'Subject and content are required.', 'http', 400);
  END IF;
  IF length(c.subject) > 200 OR length(c.content) > 100000 THEN
    RETURN jsonb_build_object('error', 'Subject or content is too long.', 'http', 400);
  END IF;

  IF NOT EXISTS (SELECT 1 FROM public.campaign_recipients WHERE campaign_id = c.id) THEN
    -- Interrupted by the version that kept no record of who had received it.
    IF c.status = 'sending' OR (c.status = 'failed' AND COALESCE(c.recipients_count, 0) > 0) THEN
      UPDATE public.campaigns
      SET status = 'failed',
          last_error = 'This send was interrupted before deliveries were recorded person by person, so continuing could mail people twice. Duplicate it to send it again.'
      WHERE id = c.id
      RETURNING last_error INTO c.last_error;
      RETURN jsonb_build_object('error', c.last_error, 'http', 409);
    END IF;

    INSERT INTO public.campaign_recipients (campaign_id, user_id, subscriber_id, email, status, error)
    SELECT c.id, c.user_id, s.id, lower(s.email),
           CASE WHEN public.is_deliverable_email(s.email) THEN 'queued' ELSE 'failed' END,
           CASE WHEN public.is_deliverable_email(s.email) THEN NULL ELSE 'Not a valid email address.' END
    FROM public.subscribers s
    WHERE s.user_id = c.user_id AND s.status = 'active'
    ORDER BY s.created_at, s.id
    ON CONFLICT (campaign_id, email) DO NOTHING;

    IF NOT EXISTS (SELECT 1 FROM public.campaign_recipients WHERE campaign_id = c.id AND status = 'queued') THEN
      DELETE FROM public.campaign_recipients WHERE campaign_id = c.id;
      RETURN jsonb_build_object('error', 'You have no active subscribers.', 'http', 400);
    END IF;
  END IF;

  UPDATE public.campaigns
  SET status = 'sending', last_error = NULL, sent_at = COALESCE(sent_at, now())
  WHERE id = c.id;
  RETURN jsonb_build_object('ok', true);
END;
$$;

-- Take the campaign for a few minutes. 'busy': another worker has it.
-- 'stopped': too many addresses do not exist. Mail providers judge the whole
-- sending domain by that, so ask the owner before going on (once).
CREATE OR REPLACE FUNCTION public.begin_campaign_slice(p_campaign_id UUID)
RETURNS TEXT
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_warned BOOLEAN;
  v_attempted BIGINT;
  v_bounced BIGINT;
BEGIN
  UPDATE public.campaigns SET processing_until = now() + interval '4 minutes'
  WHERE id = p_campaign_id AND status = 'sending' AND (processing_until IS NULL OR processing_until < now())
  RETURNING bounce_warning INTO v_warned;
  IF NOT FOUND THEN RETURN 'busy'; END IF;

  IF NOT v_warned THEN
    SELECT count(*) FILTER (WHERE status IN ('sent', 'delivered', 'bounced', 'complained')),
           count(*) FILTER (WHERE status = 'bounced')
    INTO v_attempted, v_bounced
    FROM public.campaign_recipients WHERE campaign_id = p_campaign_id;
    IF v_bounced >= 20 AND v_bounced * 10 >= v_attempted THEN
      UPDATE public.campaigns
      SET status = 'failed', processing_until = NULL, bounce_warning = true,
          last_error = format('Stopped after %s emails: %s of the addresses bounced. Remove old addresses from your list before you continue, or providers will start to treat your mail as spam.', v_attempted, v_bounced)
      WHERE id = p_campaign_id;
      RETURN 'stopped';
    END IF;
  END IF;
  RETURN 'ok';
END;
$$;

-- The next people to mail. A batch whose outcome was never recorded (crash,
-- lost reply) comes first and keeps its batch_id: that id is the provider's
-- idempotency key, so asking again cannot deliver it twice.
CREATE OR REPLACE FUNCTION public.claim_campaign_batch(p_campaign_id UUID, p_limit INTEGER)
RETURNS TABLE (recipient_id UUID, batch_id UUID, email TEXT, name TEXT, unsubscribe_token UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
#variable_conflict use_column
DECLARE
  v_batch UUID;
  v_picked UUID[];
BEGIN
  -- The provider forgets keys after 24 hours. Past that, sending again might
  -- be a second copy, so do not.
  UPDATE public.campaign_recipients r
  SET status = 'failed', lease_until = NULL,
      error = 'The email provider never confirmed this one. It was not sent again, to avoid a duplicate.'
  WHERE r.campaign_id = p_campaign_id AND r.status = 'sending' AND r.batch_started_at < now() - interval '23 hours';

  -- Everybody in an unanswered batch has left the list: nothing to ask again.
  UPDATE public.campaign_recipients r
  SET status = 'skipped', lease_until = NULL
  WHERE r.campaign_id = p_campaign_id AND r.status = 'sending' AND r.lease_until < now()
    AND NOT EXISTS (
      SELECT 1 FROM public.campaign_recipients o
      JOIN public.subscribers s ON s.id = o.subscriber_id AND s.status = 'active'
      WHERE o.batch_id = r.batch_id AND o.status = 'sending');

  SELECT r.batch_id INTO v_batch
  FROM public.campaign_recipients r
  WHERE r.campaign_id = p_campaign_id AND r.status = 'sending' AND r.lease_until < now()
  ORDER BY r.batch_started_at LIMIT 1;

  IF FOUND THEN
    UPDATE public.campaign_recipients r SET lease_until = now() + interval '5 minutes'
    WHERE r.batch_id = v_batch AND r.status = 'sending' AND r.lease_until < now();
  ELSE
    LOOP
      v_picked := ARRAY(
        SELECT r.id FROM public.campaign_recipients r
        WHERE r.campaign_id = p_campaign_id AND r.status = 'queued'
        ORDER BY r.id LIMIT greatest(p_limit, 1) FOR UPDATE SKIP LOCKED);
      EXIT WHEN cardinality(v_picked) = 0;

      UPDATE public.campaign_recipients r SET status = 'skipped'
      WHERE r.id = ANY (v_picked)
        AND NOT EXISTS (SELECT 1 FROM public.subscribers s WHERE s.id = r.subscriber_id AND s.status = 'active');

      v_batch := gen_random_uuid();
      UPDATE public.campaign_recipients r
      SET status = 'sending', batch_id = v_batch, batch_started_at = now(), lease_until = now() + interval '5 minutes'
      WHERE r.id = ANY (v_picked) AND r.status = 'queued';
      EXIT WHEN FOUND;
    END LOOP;
  END IF;

  RETURN QUERY
    SELECT r.id, r.batch_id, s.email, s.name, s.unsubscribe_token
    FROM public.campaign_recipients r
    JOIN public.subscribers s ON s.id = r.subscriber_id AND s.status = 'active'
    WHERE r.batch_id = v_batch AND r.status = 'sending'
    ORDER BY r.id;
END;
$$;

-- Record what the provider said about a batch.
--   accepted   p_results: [{ "id", "provider_id" } | { "id", "error" }]
--   duplicate  the provider already accepted this batch earlier
--   refused    nothing was sent; the people go back in the queue
--   unknown    no usable answer; ask again later with the same batch_id
CREATE OR REPLACE FUNCTION public.finish_campaign_batch(p_batch_id UUID, p_outcome TEXT, p_results JSONB DEFAULT '[]'::jsonb)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  IF p_outcome = 'accepted' THEN
    UPDATE public.campaign_recipients r
    SET status = CASE WHEN r.status <> 'sending' THEN r.status   -- a webhook was faster
                      WHEN x.error IS NOT NULL THEN 'failed' ELSE 'sent' END,
        provider_id = COALESCE(x.provider_id, r.provider_id),
        error = COALESCE(left(x.error, 500), r.error),
        sent_at = CASE WHEN x.error IS NULL THEN COALESCE(r.sent_at, now()) END,
        lease_until = NULL
    FROM jsonb_to_recordset(p_results) AS x(id UUID, provider_id TEXT, error TEXT)
    WHERE r.batch_id = p_batch_id AND r.id = x.id;
    -- In the batch but not in the request: they left the list in the meantime.
    UPDATE public.campaign_recipients SET status = 'skipped', lease_until = NULL
    WHERE batch_id = p_batch_id AND status = 'sending';
  ELSIF p_outcome = 'duplicate' THEN
    UPDATE public.campaign_recipients
    SET status = 'sent', sent_at = COALESCE(sent_at, batch_started_at), lease_until = NULL
    WHERE batch_id = p_batch_id AND status = 'sending';
  ELSIF p_outcome = 'refused' THEN
    UPDATE public.campaign_recipients
    SET status = 'queued', batch_id = NULL, batch_started_at = NULL, lease_until = NULL
    WHERE batch_id = p_batch_id AND status = 'sending';
  ELSIF p_outcome = 'unknown' THEN
    UPDATE public.campaign_recipients SET lease_until = now() - interval '1 second'
    WHERE batch_id = p_batch_id AND status = 'sending';
  ELSE
    RAISE EXCEPTION 'Unknown batch outcome %', p_outcome;
  END IF;
END;
$$;

-- End of a worker's turn: release the campaign, update its totals, and close
-- it when nobody is left. With p_error it is stopped and can be continued.
CREATE OR REPLACE FUNCTION public.settle_campaign(p_campaign_id UUID, p_error TEXT DEFAULT NULL)
RETURNS JSONB
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  n RECORD;
  v_status TEXT;
  v_error TEXT;
BEGIN
  SELECT count(*) AS total,
         count(*) FILTER (WHERE status IN ('sent', 'delivered', 'bounced', 'complained')) AS sent,
         count(*) FILTER (WHERE status = 'failed') AS failed,
         count(*) FILTER (WHERE status = 'skipped') AS skipped,
         count(*) FILTER (WHERE status IN ('queued', 'sending')) AS remaining,
         min(error) FILTER (WHERE status = 'failed') AS example
  INTO n FROM public.campaign_recipients WHERE campaign_id = p_campaign_id;

  UPDATE public.campaigns
  SET status = CASE WHEN p_error IS NOT NULL THEN 'failed'
                    WHEN n.remaining > 0 OR stop_reason IS NOT NULL THEN 'sending'
                    WHEN n.sent = 0 THEN 'failed'
                    ELSE 'sent' END,
      last_error = COALESCE(left(p_error, 500), CASE WHEN n.failed > 0 THEN left(n.example, 500) END),
      recipients_count = n.sent,
      failed_count = n.failed,
      sent_at = CASE WHEN n.sent > 0 THEN sent_at END,
      stop_reason = CASE WHEN p_error IS NULL THEN stop_reason END,
      processing_until = NULL
  WHERE id = p_campaign_id
  RETURNING status, last_error INTO v_status, v_error;

  RETURN jsonb_build_object('status', v_status, 'error', v_error, 'total', n.total, 'sent', n.sent,
                            'failed', n.failed, 'skipped', n.skipped, 'remaining', n.remaining);
END;
$$;

-- What a delivery report from the provider means for the campaign and, for
-- dead addresses and spam complaints, for the subscriber. Safe to repeat and
-- in any order (webhooks guarantee neither). Returns false when the email was
-- not part of a campaign.
CREATE OR REPLACE FUNCTION public.record_email_event(
  p_type TEXT,
  p_provider_id TEXT,
  p_email TEXT DEFAULT NULL,
  p_permanent BOOLEAN DEFAULT false,
  p_detail TEXT DEFAULT NULL,
  p_at TIMESTAMP WITH TIME ZONE DEFAULT now()
)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  r public.campaign_recipients%ROWTYPE;
BEGIN
  SELECT * INTO r FROM public.campaign_recipients WHERE provider_id = p_provider_id LIMIT 1 FOR UPDATE;
  IF NOT FOUND AND p_email IS NOT NULL THEN
    -- The id is not stored (yet): the report was faster than the reply, or the
    -- reply was lost. The newest email to this address without an id is the one.
    SELECT * INTO r FROM public.campaign_recipients
    WHERE email = lower(p_email) AND provider_id IS NULL AND status IN ('sending', 'sent')
      AND batch_started_at BETWEEN p_at - interval '3 days' AND p_at + interval '5 minutes'
    ORDER BY batch_started_at DESC LIMIT 1 FOR UPDATE;
  END IF;
  IF r.id IS NULL THEN RETURN false; END IF;

  UPDATE public.campaign_recipients SET
    provider_id = COALESCE(provider_id, p_provider_id),
    confirmed_at = COALESCE(confirmed_at, now()),
    sent_at = COALESCE(sent_at, p_at),
    status = CASE
      WHEN p_type = 'complained' THEN 'complained'
      WHEN p_type = 'bounced' AND status <> 'complained' THEN 'bounced'
      WHEN p_type = 'failed' AND status IN ('sending', 'sent') THEN 'failed'
      WHEN p_type IN ('delivered', 'opened', 'clicked') AND status IN ('sending', 'sent') THEN 'delivered'
      ELSE status END,
    delivered_at = CASE WHEN p_type IN ('delivered', 'opened', 'clicked') THEN COALESCE(delivered_at, p_at) ELSE delivered_at END,
    opened_at = CASE WHEN p_type IN ('opened', 'clicked') THEN COALESCE(opened_at, p_at) ELSE opened_at END,
    clicked_at = CASE WHEN p_type = 'clicked' THEN COALESCE(clicked_at, p_at) ELSE clicked_at END,
    error = CASE WHEN p_type IN ('bounced', 'failed') THEN COALESCE(left(p_detail, 500), error) ELSE error END
  WHERE id = r.id;

  -- Only the first report counts: a repeated old one must not undo a later
  -- resubscription.
  IF p_type = 'complained' AND r.status <> 'complained' THEN
    UPDATE public.subscribers SET status = 'complained'
    WHERE id = r.subscriber_id AND status IN ('active', 'pending', 'bounced');
  ELSIF p_type IN ('bounced', 'failed') AND p_permanent AND r.status NOT IN ('bounced', 'complained', 'failed') THEN
    UPDATE public.subscribers SET status = 'bounced'
    WHERE id = r.subscriber_id AND status IN ('active', 'pending');
  END IF;
  RETURN true;
END;
$$;

-- Emails the provider accepted but has not said a word about since. It can
-- accept an email and then not send it (sending limit reached, address on its
-- blocklist) without any report, so the worker asks about these one by one.
-- Newest first: a limit always hits the end of a campaign.
CREATE OR REPLACE FUNCTION public.unconfirmed_recipients(
  p_limit INTEGER,
  p_campaign_id UUID DEFAULT NULL,
  p_min_age INTERVAL DEFAULT interval '3 minutes'
)
RETURNS TABLE (recipient_id UUID, campaign_id UUID, provider_id TEXT)
LANGUAGE sql
SECURITY DEFINER
SET search_path = public
AS $$
  UPDATE public.campaign_recipients r SET checked_at = now()
  WHERE r.id IN (
    SELECT x.id FROM public.campaign_recipients x
    WHERE x.status = 'sent' AND x.confirmed_at IS NULL AND x.provider_id IS NOT NULL
      AND x.sent_at BETWEEN now() - interval '3 days' AND now() - p_min_age
      AND (x.checked_at IS NULL OR x.checked_at < now() - greatest(p_min_age * 5, interval '10 seconds'))
      AND (p_campaign_id IS NULL OR x.campaign_id = p_campaign_id)
    ORDER BY x.sent_at DESC LIMIT greatest(p_limit, 1) FOR UPDATE SKIP LOCKED)
  RETURNING r.id, r.campaign_id, r.provider_id;
$$;

-- These were accepted and then certainly not sent: put them back in the queue
-- and stop the campaign with the reason, so that its owner can continue it.
CREATE OR REPLACE FUNCTION public.requeue_recipients(p_campaign_id UUID, p_recipient_ids UUID[], p_reason TEXT)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.campaign_recipients
  SET status = 'queued', provider_id = NULL, batch_id = NULL, batch_started_at = NULL,
      lease_until = NULL, sent_at = NULL, checked_at = NULL
  WHERE campaign_id = p_campaign_id AND id = ANY (p_recipient_ids) AND status = 'sent' AND confirmed_at IS NULL;
  PERFORM public.refresh_campaign(p_campaign_id, p_reason);
END;
$$;

-- New totals for a campaign, unless a worker has it: that one writes its own.
CREATE OR REPLACE FUNCTION public.refresh_campaign(p_campaign_id UUID, p_error TEXT DEFAULT NULL)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  PERFORM 1 FROM public.campaigns
  WHERE id = p_campaign_id AND (processing_until IS NULL OR processing_until < now()) FOR UPDATE;
  -- A campaign that was stopped keeps the reason it was stopped for.
  IF FOUND THEN
    PERFORM public.settle_campaign(p_campaign_id, COALESCE(p_error,
      (SELECT c.last_error FROM public.campaigns c
       WHERE c.id = p_campaign_id AND c.status = 'failed'
         AND EXISTS (SELECT 1 FROM public.campaign_recipients r WHERE r.campaign_id = c.id AND r.status IN ('queued', 'sending')))));
  END IF;
END;
$$;

-- ---------------------------------------------------
-- 8. Scheduling
-- ---------------------------------------------------
-- When the cron job last called. The app only offers scheduling while it
-- does: a "scheduled" campaign that nothing will ever send is worse than none.
CREATE TABLE IF NOT EXISTS public.scheduler_heartbeat (
  id BOOLEAN NOT NULL PRIMARY KEY DEFAULT true CHECK (id),
  seen_at TIMESTAMP WITH TIME ZONE NOT NULL DEFAULT now()
);
ALTER TABLE public.scheduler_heartbeat ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.scheduler_heartbeat FROM anon, authenticated;

CREATE OR REPLACE FUNCTION public.scheduler_ready()
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (SELECT 1 FROM public.scheduler_heartbeat WHERE seen_at > now() - interval '10 minutes');
$$;

-- Records the heartbeat and returns the campaigns that need work: those whose
-- time has come, and those left unfinished (closed tab, crash).
CREATE OR REPLACE FUNCTION public.due_campaigns(p_limit INTEGER DEFAULT 5)
RETURNS TABLE (campaign_id UUID, owner_id UUID)
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  INSERT INTO public.scheduler_heartbeat (id, seen_at) VALUES (true, now())
  ON CONFLICT (id) DO UPDATE SET seen_at = now();
  RETURN QUERY
    SELECT c.id, c.user_id FROM public.campaigns c
    WHERE c.user_id IS NOT NULL
      AND ((c.status = 'scheduled' AND c.scheduled_for <= now())
        OR (c.status = 'sending' AND (c.processing_until IS NULL OR c.processing_until < now())))
    ORDER BY COALESCE(c.scheduled_for, c.updated_at)
    LIMIT greatest(p_limit, 1);
END;
$$;

CREATE OR REPLACE FUNCTION public.schedule_campaign(p_campaign_id UUID, p_at TIMESTAMP WITH TIME ZONE)
RETURNS VOID
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  c public.campaigns%ROWTYPE;
BEGIN
  SELECT * INTO c FROM public.campaigns WHERE id = p_campaign_id AND user_id = auth.uid() FOR UPDATE;
  IF NOT FOUND THEN RAISE EXCEPTION 'Campaign not found.'; END IF;
  IF c.status NOT IN ('draft', 'scheduled') THEN RAISE EXCEPTION 'Only a draft can be scheduled.'; END IF;
  IF btrim(COALESCE(c.subject, '')) = '' OR btrim(COALESCE(c.content, '')) = '' THEN
    RAISE EXCEPTION 'Subject and content are required.';
  END IF;
  IF p_at IS NULL OR p_at <= now() THEN RAISE EXCEPTION 'Choose a time in the future.'; END IF;
  IF p_at > now() + interval '1 year' THEN RAISE EXCEPTION 'Choose a time within the next year.'; END IF;
  IF NOT public.scheduler_ready() THEN RAISE EXCEPTION 'Scheduled sending is not set up on this server.'; END IF;

  UPDATE public.campaigns SET status = 'scheduled', scheduled_for = p_at, last_error = NULL WHERE id = c.id;
END;
$$;

CREATE OR REPLACE FUNCTION public.unschedule_campaign(p_campaign_id UUID)
RETURNS BOOLEAN
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
BEGIN
  UPDATE public.campaigns SET status = 'draft', scheduled_for = NULL
  WHERE id = p_campaign_id AND user_id = auth.uid() AND status = 'scheduled';
  RETURN FOUND;
END;
$$;

-- ---------------------------------------------------
-- 9. Numbers for the Campaigns page (RLS applies)
-- ---------------------------------------------------
CREATE OR REPLACE FUNCTION public.get_campaign_stats(p_campaign_id UUID DEFAULT NULL)
RETURNS TABLE (
  campaign_id UUID, total BIGINT, sent BIGINT, delivered BIGINT, opened BIGINT, clicked BIGINT,
  bounced BIGINT, complained BIGINT, failed BIGINT, skipped BIGINT, remaining BIGINT
)
LANGUAGE sql
STABLE
SET search_path = public
AS $$
  SELECT r.campaign_id,
         count(*),
         count(*) FILTER (WHERE r.status IN ('sent', 'delivered', 'bounced', 'complained')),
         count(*) FILTER (WHERE r.delivered_at IS NOT NULL),
         count(*) FILTER (WHERE r.opened_at IS NOT NULL),
         count(*) FILTER (WHERE r.clicked_at IS NOT NULL),
         count(*) FILTER (WHERE r.status = 'bounced'),
         count(*) FILTER (WHERE r.status = 'complained'),
         count(*) FILTER (WHERE r.status = 'failed'),
         count(*) FILTER (WHERE r.status = 'skipped'),
         count(*) FILTER (WHERE r.status IN ('queued', 'sending'))
  FROM public.campaign_recipients r
  WHERE r.user_id = auth.uid() AND (p_campaign_id IS NULL OR r.campaign_id = p_campaign_id)
  GROUP BY r.campaign_id;
$$;

-- ---------------------------------------------------
-- 10. Who may call what
-- ---------------------------------------------------
-- Supabase grants new functions to the API roles by default.
DO $$
DECLARE
  f TEXT;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'claim_confirmation(uuid)',
    'queue_campaign(uuid, uuid, boolean)',
    'begin_campaign_slice(uuid)',
    'claim_campaign_batch(uuid, integer)',
    'finish_campaign_batch(uuid, text, jsonb)',
    'settle_campaign(uuid, text)',
    'record_email_event(text, text, text, boolean, text, timestamptz)',
    'unconfirmed_recipients(integer, uuid, interval)',
    'requeue_recipients(uuid, uuid[], text)',
    'refresh_campaign(uuid, text)',
    'due_campaigns(integer)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon, authenticated', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO service_role', f);
  END LOOP;
  FOREACH f IN ARRAY ARRAY[
    'scheduler_ready()',
    'schedule_campaign(uuid, timestamptz)',
    'unschedule_campaign(uuid)',
    'get_campaign_stats(uuid)'
  ] LOOP
    EXECUTE format('REVOKE ALL ON FUNCTION public.%s FROM PUBLIC, anon', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION public.%s TO authenticated', f);
  END LOOP;
END $$;

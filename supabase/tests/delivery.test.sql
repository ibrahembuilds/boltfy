-- Tests for 20261225000000_delivery_pipeline.sql. Uses the t.* helpers and the
-- alice / bob accounts from platform.test.sql, which runs first.
\set ON_ERROR_STOP on
\set QUIET on

INSERT INTO auth.users (id, email) VALUES
  ('dddddddd-dddd-dddd-dddd-dddddddddddd', 'dave@owner.test'),
  ('eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', 'erin@owner.test');

INSERT INTO public.custom_forms (id, name, slug, fields, settings, user_id) VALUES
  ('d1111111-1111-1111-1111-111111111111', 'Dave News', 'dave-news',
   '[{"id":"e","type":"email","label":"Email","required":true},{"id":"n","type":"text","label":"Your name"},{"id":"ok","type":"checkbox","label":"I agree","required":true}]',
   '{"style":{"isSubscriberForm":true}}', 'dddddddd-dddd-dddd-dddd-dddddddddddd'),
  ('d2222222-2222-2222-2222-222222222222', 'Dave Double', 'dave-double',
   '[{"id":"e","type":"email","label":"Email"}]',
   '{"style":{"isSubscriberForm":true,"doubleOptIn":true}}', 'dddddddd-dddd-dddd-dddd-dddddddddddd'),
  ('d3333333-3333-3333-3333-333333333333', 'Erin Full', 'erin-full',
   '[{"id":"e","type":"email","label":"Email"}]',
   '{"style":{"isSubscriberForm":true}}', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee');

-- ===================================================
-- 1. Addresses
-- ===================================================
DO $do$
DECLARE a text;
BEGIN
  FOREACH a IN ARRAY ARRAY['a@b.co', 'o''brien@example.com', 'first.last+tag@sub.example.co.uk', 'x@example.xn--p1ai', 'a_b-c@ex-ample.com'] LOOP
    PERFORM t.ok(public.is_deliverable_email(a), 'deliverable: ' || a);
  END LOOP;
  FOREACH a IN ARRAY ARRAY['a..b@example.com', '.a@example.com', 'a.@example.com', 'a@example', 'a@-example.com', 'a@example..com',
                           'a@example.c', 'a b@example.com', 'a@b@example.com', '', repeat('a', 65) || '@example.com', 'a@example.com' || chr(10) || 'x'] LOOP
    PERFORM t.ok(NOT public.is_deliverable_email(a), 'not deliverable: ' || replace(left(a, 30), chr(10), '\n'));
  END LOOP;
  PERFORM t.ok(NOT COALESCE(public.is_deliverable_email(NULL), false), 'not deliverable: NULL');
END $do$;

-- ===================================================
-- 2. Submitting: required answers, labels, name
-- ===================================================
DO $do$
DECLARE r jsonb; s public.form_submissions%ROWTYPE;
BEGIN
  SET LOCAL ROLE anon;
  PERFORM t.throws($q$select public.submit_form('d1111111-1111-1111-1111-111111111111', '{"e":"  ","ok":true}')$q$, 'Please fill in "Email"', 'a blank required answer is refused by the server');
  PERFORM t.throws($q$select public.submit_form('d1111111-1111-1111-1111-111111111111', '{"e":"a@b.co"}')$q$, 'Please fill in "I agree"', 'a missing required answer is refused by the server');
  PERFORM t.throws($q$select public.submit_form('d1111111-1111-1111-1111-111111111111', '{"e":"a@b.co","ok":false}')$q$, 'Please fill in "I agree"', 'an unticked required box is refused');
  PERFORM t.throws($q$select public.submit_form('d1111111-1111-1111-1111-111111111111', '{"e":"a@b.co","ok":true,"n":{"x":1}}')$q$, 'Invalid submission', 'nested values are refused');
  PERFORM t.throws($q$select public.submit_public_form('d1111111-1111-1111-1111-111111111111', '{"ok":true}')$q$, 'Please fill in', 'the older function applies the same rules');
  r := public.submit_form('d1111111-1111-1111-1111-111111111111', '{"e":"o''brien@example.com","ok":true,"n":"Pat"}', 'Pat');
  RESET ROLE;
  PERFORM t.ok(r->>'subscription' = 'subscribed', 'a single opt-in form reports "subscribed"');
  PERFORM t.ok((SELECT status || name FROM public.subscribers WHERE email = 'o''brien@example.com') = 'activePat', 'an address with an apostrophe can subscribe');

  -- renaming a question must not relabel, or lose, old answers
  UPDATE public.custom_forms SET fields = '[{"id":"e","type":"email","label":"Something else","required":true}]' WHERE id = 'd1111111-1111-1111-1111-111111111111';
  SELECT * INTO s FROM public.form_submissions WHERE id = (r->>'submission_id')::uuid;
  PERFORM t.ok(s.fields = '[{"id":"e","label":"Email","type":"email"},{"id":"n","label":"Your name","type":"text"},{"id":"ok","label":"I agree","type":"checkbox"}]'::jsonb,
    'a response remembers the questions as they were asked, in order');

  SET LOCAL ROLE anon;
  r := public.submit_form('d1111111-1111-1111-1111-111111111111', '{"e":"a..b@example.com"}');
  RESET ROLE;
  PERFORM t.ok(r->>'subscription' = 'invalid_email' AND (r->>'submission_id') IS NOT NULL, 'an undeliverable address: answers saved, and the caller is told');
END $do$;

DO $do$
BEGIN
  PERFORM set_config('request.jwt.claim.sub', 'dddddddd-dddd-dddd-dddd-dddddddddddd', true);
  SET LOCAL ROLE authenticated;
  PERFORM t.throws($q$insert into public.form_submissions(form_id, metadata, user_id) values ('33333333-3333-3333-3333-333333333333', '{"email":"spam"}', 'dddddddd-dddd-dddd-dddd-dddddddddddd')$q$,
    'row-level security', 'an account cannot store responses under somebody else''s form');
  INSERT INTO public.form_submissions (form_id, metadata, user_id) VALUES ('d2222222-2222-2222-2222-222222222222', '{"e":"test"}', 'dddddddd-dddd-dddd-dddd-dddddddddddd');
  PERFORM t.ok(true, 'an owner can still test their own form');
  RESET ROLE;
END $do$;

-- ===================================================
-- 3. Subscriber limit
-- ===================================================
DO $do$
DECLARE r jsonb;
BEGIN
  INSERT INTO public.subscribers (email, name, user_id)
  SELECT 'p' || g || '@list.test', 'P', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee' FROM generate_series(1, 10000) g;
  PERFORM t.ok(true, 'a list can hold exactly 10,000 people');

  PERFORM set_config('request.jwt.claim.sub', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee', true);
  SET LOCAL ROLE authenticated;
  PERFORM t.throws($q$insert into public.subscribers(email,name,user_id) values ('one-more@list.test','x','eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee')$q$,
    'Subscriber limit reached', 'the 10,001st is refused');
  INSERT INTO public.subscribers (email, name, user_id) VALUES ('p1@list.test', 'again', 'eeeeeeee-eeee-eeee-eeee-eeeeeeeeeeee') ON CONFLICT DO NOTHING;
  PERFORM t.ok(true, 'importing people who are already on a full list is not an error');
  RESET ROLE;

  SET LOCAL ROLE anon;
  r := public.submit_form('d3333333-3333-3333-3333-333333333333', '{"e":"visitor@example.com"}');
  RESET ROLE;
  PERFORM t.ok(EXISTS (SELECT 1 FROM public.form_submissions WHERE id = (r->>'submission_id')::uuid), 'a full list does not cost the visitor their submission');
  PERFORM t.ok(r->'subscription' = 'null'::jsonb, 'and they are not told that they joined');
END $do$;

-- ===================================================
-- 4. Opt-outs are remembered
-- ===================================================
DO $do$
DECLARE v_id uuid; dave constant uuid := 'dddddddd-dddd-dddd-dddd-dddddddddddd';
BEGIN
  INSERT INTO public.subscribers (email, name, user_id, status) VALUES ('left@example.com', 'L', dave, 'unsubscribed'), ('stays@example.com', 'S', dave, 'active');
  PERFORM set_config('request.jwt.claim.sub', dave::text, true);
  SET LOCAL ROLE authenticated;
  DELETE FROM public.subscribers WHERE email IN ('left@example.com', 'stays@example.com');
  INSERT INTO public.subscribers (email, name, user_id, status) VALUES (' LEFT@example.com', 'L', dave, 'active'), ('stays@example.com', 'S', dave, 'active');
  PERFORM t.ok((SELECT status FROM public.subscribers WHERE email = 'left@example.com') = 'unsubscribed', 'delete + re-import does not re-enrol somebody who opted out');
  PERFORM t.ok((SELECT status FROM public.subscribers WHERE email = 'stays@example.com') = 'active', 'somebody who had not opted out is added normally');
  PERFORM t.throws('select * from public.opt_outs', 'permission denied', 'accounts cannot read the opt-out table');

  -- the owner says "they asked me to": allowed, and the memory is cleared
  UPDATE public.subscribers SET status = 'active' WHERE email = 'left@example.com';
  DELETE FROM public.subscribers WHERE email = 'left@example.com';
  INSERT INTO public.subscribers (email, name, user_id) VALUES ('left@example.com', 'L', dave);
  PERFORM t.ok((SELECT status FROM public.subscribers WHERE email = 'left@example.com') = 'active', 'after an explicit resubscribe the old opt-out no longer applies');
  RESET ROLE;
  PERFORM t.ok(NOT EXISTS (SELECT 1 FROM public.opt_outs WHERE email_hash LIKE '%@%'), 'the opt-out memory holds no addresses');

  INSERT INTO public.subscribers (email, name, user_id) VALUES ('left@example.com', 'L', 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb');
  PERFORM t.ok((SELECT status FROM public.subscribers WHERE email = 'left@example.com' AND user_id = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb') = 'active',
    'an opt-out from one owner does not affect another');
END $do$;

-- ===================================================
-- 5. Double opt-in and coming back
-- ===================================================
DO $do$
DECLARE r jsonb; c record; n int; dave constant uuid := 'dddddddd-dddd-dddd-dddd-dddddddddddd';
BEGIN
  SET LOCAL ROLE anon;
  r := public.submit_form('d2222222-2222-2222-2222-222222222222', '{"e":"New@Example.com"}');
  PERFORM t.throws('select * from public.claim_confirmation(gen_random_uuid())', 'permission denied', 'visitors cannot fetch confirmation tokens');
  PERFORM t.throws('select * from public.subscription_confirmations', 'permission denied', 'visitors cannot read confirmation tokens');
  RESET ROLE;
  PERFORM t.ok(r->>'subscription' = 'confirm', 'a double opt-in form reports "confirm"');
  PERFORM t.ok((SELECT status FROM public.subscribers WHERE email = 'new@example.com' AND user_id = dave) = 'pending', 'and the person is pending, not active');

  SELECT * INTO c FROM public.claim_confirmation((r->>'submission_id')::uuid);
  PERFORM t.ok(c.token IS NOT NULL AND c.email = 'new@example.com' AND c.owner_id = dave AND c.form_name = 'Dave Double', 'the server is handed one confirmation email to send');
  SELECT count(*) INTO n FROM public.claim_confirmation((r->>'submission_id')::uuid);
  PERFORM t.ok(n = 0, 'and only once');

  INSERT INTO public.user_settings (user_id, sender_name) VALUES (dave, 'Dave Co');
  SET LOCAL ROLE anon;
  PERFORM t.ok(public.confirm_subscription(gen_random_uuid()) = '{"ok":false}'::jsonb, 'an unknown confirmation link does nothing');
  PERFORM t.ok(public.confirm_subscription(c.token) = '{"ok":true,"sender":"Dave Co"}'::jsonb, 'the right link confirms and names the sender');
  RESET ROLE;
  PERFORM t.ok((SELECT status FROM public.subscribers WHERE email = 'new@example.com' AND user_id = dave) = 'active', 'the person is active after confirming');

  -- leaves; the old link must not bring them back
  UPDATE public.subscribers SET status = 'unsubscribed' WHERE email = 'new@example.com' AND user_id = dave;
  SET LOCAL ROLE anon;
  PERFORM public.confirm_subscription(c.token);
  RESET ROLE;
  PERFORM t.ok((SELECT status FROM public.subscribers WHERE email = 'new@example.com' AND user_id = dave) = 'unsubscribed', 'a used link does not re-enrol somebody who left since');

  -- comes back through a plain form: same answer as for anybody else, plus an email
  SET LOCAL ROLE anon;
  r := public.submit_form('d1111111-1111-1111-1111-111111111111', '{"e":"new@example.com"}');
  RESET ROLE;
  PERFORM t.ok(r->>'subscription' = 'subscribed', 'the answer does not reveal that the address had opted out');
  PERFORM t.ok((SELECT status FROM public.subscribers WHERE email = 'new@example.com' AND user_id = dave) = 'unsubscribed', 'typing an address into a form does not undo an opt-out');
  SELECT * INTO c FROM public.claim_confirmation((r->>'submission_id')::uuid);
  PERFORM t.ok(c.token IS NOT NULL, 'but its owner is asked by email');
  PERFORM public.confirm_subscription(c.token);
  PERFORM t.ok((SELECT status FROM public.subscribers WHERE email = 'new@example.com' AND user_id = dave) = 'active', 'and can rejoin that way');

  SET LOCAL ROLE anon;
  r := public.submit_form('d1111111-1111-1111-1111-111111111111', '{"e":"new@example.com"}');
  RESET ROLE;
  SELECT count(*) INTO n FROM public.claim_confirmation((r->>'submission_id')::uuid);
  PERFORM t.ok(n = 0, 'an active subscriber gets no confirmation email');

  -- expiry
  SET LOCAL ROLE anon;
  r := public.submit_form('d2222222-2222-2222-2222-222222222222', '{"e":"late@example.com"}');
  RESET ROLE;
  SELECT * INTO c FROM public.claim_confirmation((r->>'submission_id')::uuid);
  UPDATE public.subscription_confirmations SET created_at = now() - interval '8 days' WHERE token = c.token;
  PERFORM t.ok(public.confirm_subscription(c.token) = '{"ok":false}'::jsonb, 'a confirmation link expires after 7 days');

  -- nobody's inbox can be flooded through forms: 3 per address per day, all owners together
  n := 0;
  FOR i IN 1..6 LOOP
    r := public.submit_form('d2222222-2222-2222-2222-222222222222', '{"e":"victim@example.com"}');
    n := n + (SELECT count(*) FROM public.claim_confirmation((r->>'submission_id')::uuid));
  END LOOP;
  PERFORM t.ok(n = 3, 'at most 3 confirmation emails a day to one address (' || n || ')');
END $do$;

-- ===================================================
-- 6. A campaign's journey
-- ===================================================
CREATE FUNCTION t.count(c uuid, s text) RETURNS bigint LANGUAGE sql AS
$$ SELECT count(*) FROM public.campaign_recipients WHERE campaign_id = c AND status = s $$;

DO $do$
DECLARE
  bob constant uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
  c uuid; r jsonb; b1 uuid; b2 uuid; n int; ids uuid[]; rec uuid;
BEGIN
  DELETE FROM public.subscribers WHERE user_id = bob;
  INSERT INTO public.subscribers (email, name, user_id, created_at)
  SELECT 'r' || lpad(g::text, 2, '0') || '@list.test', 'R' || g, bob, now() - interval '1 day' + g * interval '1 second' FROM generate_series(1, 10) g;
  INSERT INTO public.subscribers (email, name, user_id, status) VALUES ('gone@list.test', 'x', bob, 'unsubscribed'), ('a..b@list.test', 'x', bob, 'active');
  INSERT INTO public.campaigns (subject, content, user_id) VALUES ('Hello', 'Body', bob) RETURNING id INTO c;

  PERFORM t.ok(public.queue_campaign(c, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa')->>'http' = '404', 'nobody can send somebody else''s campaign');
  r := public.queue_campaign(c, bob);
  PERFORM t.ok(r = '{"ok":true}'::jsonb AND t.count(c, 'queued') = 10, 'the audience is the active subscribers');
  PERFORM t.ok(t.count(c, 'failed') = 1, 'an address the provider would refuse is set aside, not allowed to block its batch');

  PERFORM t.ok(public.begin_campaign_slice(c) = 'ok' AND public.begin_campaign_slice(c) = 'busy', 'only one worker at a time');

  SELECT array_agg(recipient_id), min(batch_id::text)::uuid INTO ids, b1 FROM public.claim_campaign_batch(c, 4);
  PERFORM t.ok(cardinality(ids) = 4 AND t.count(c, 'sending') = 4, 'a batch is claimed');
  PERFORM public.finish_campaign_batch(b1, 'accepted',
    jsonb_build_array(jsonb_build_object('id', ids[1], 'provider_id', 'p1'), jsonb_build_object('id', ids[2], 'provider_id', 'p2'),
                      jsonb_build_object('id', ids[3], 'provider_id', 'p3'), jsonb_build_object('id', ids[4], 'error', 'Invalid to')));
  PERFORM t.ok(t.count(c, 'sent') = 3 AND t.count(c, 'failed') = 2, 'one refused address does not affect the others in its batch');

  -- the reply is lost
  SELECT array_agg(recipient_id), min(batch_id::text)::uuid INTO ids, b1 FROM public.claim_campaign_batch(c, 4);
  PERFORM public.finish_campaign_batch(b1, 'unknown');
  SELECT min(batch_id::text)::uuid, count(*) INTO b2, n FROM public.claim_campaign_batch(c, 4);
  PERFORM t.ok(b1 = b2 AND n = 4, 'an unanswered batch is asked again under the same key, with the same people');
  PERFORM public.finish_campaign_batch(b1, 'unknown');
  UPDATE public.subscribers SET status = 'unsubscribed' WHERE id = (SELECT subscriber_id FROM public.campaign_recipients WHERE id = ids[1]);
  SELECT count(*) INTO n FROM public.claim_campaign_batch(c, 4);
  PERFORM t.ok(n = 3, 'somebody who unsubscribed in the meantime is left out of the repeat');
  PERFORM public.finish_campaign_batch(b1, 'duplicate');
  PERFORM t.ok(t.count(c, 'sent') = 7, 'if the provider had it already, the whole batch counts as sent');

  -- refused as a whole (quota, bad key): everybody goes back in the queue
  SELECT min(batch_id::text)::uuid INTO b1 FROM public.claim_campaign_batch(c, 4);
  PERFORM public.finish_campaign_batch(b1, 'refused');
  PERFORM t.ok(t.count(c, 'queued') = 2 AND t.count(c, 'sending') = 0, 'a refused batch goes back in the queue');
  r := public.settle_campaign(c, 'Daily quota reached');
  PERFORM t.ok(r->>'status' = 'failed' AND (r->>'remaining')::int = 2 AND (r->>'sent')::int = 7, 'the campaign stops and says how many are left');

  -- people who join or leave before the campaign is continued
  INSERT INTO public.subscribers (email, name, user_id) VALUES ('late-joiner@list.test', 'L', bob);
  SELECT id INTO rec FROM public.campaign_recipients WHERE campaign_id = c AND status = 'queued' ORDER BY id LIMIT 1;
  DELETE FROM public.subscribers WHERE id = (SELECT subscriber_id FROM public.campaign_recipients WHERE id = rec);
  PERFORM t.ok((SELECT status || COALESCE(email, '-') FROM public.campaign_recipients WHERE id = rec) = 'skipped-', 'deleting a subscriber takes them out of the queue and erases their address from it');
  r := public.queue_campaign(c, bob);
  PERFORM t.ok(r = '{"ok":true}'::jsonb AND t.count(c, 'queued') = 1, 'continuing does not rebuild the audience');
  PERFORM t.ok(public.begin_campaign_slice(c) = 'ok', 'the campaign can be continued');
  SELECT min(batch_id::text)::uuid, count(*) INTO b1, n FROM public.claim_campaign_batch(c, 4);
  PERFORM t.ok(n = 1, 'only the person who is left is mailed');

  -- gave up waiting: past the provider's 24 hour memory a repeat could be a duplicate
  UPDATE public.campaign_recipients SET batch_started_at = now() - interval '24 hours', lease_until = now() - interval '1 hour' WHERE batch_id = b1;
  SELECT count(*) INTO n FROM public.claim_campaign_batch(c, 4);
  PERFORM t.ok(n = 0 AND t.count(c, 'failed') = 3, 'an old unconfirmed batch is never sent again');

  r := public.settle_campaign(c);
  PERFORM t.ok(r->>'status' = 'sent' AND (SELECT recipients_count = 7 AND failed_count = 3 AND processing_until IS NULL FROM public.campaigns WHERE id = c), 'the campaign closes with true totals');
  PERFORM t.ok(public.queue_campaign(c, bob)->>'http' = '409', 'and cannot be sent a second time');

  -- webhooks
  PERFORM t.ok(NOT public.record_email_event('bounced', 'someone-elses-id', NULL, true), 'a report about an unknown email is ignored');
  PERFORM public.record_email_event('opened', 'p1');
  PERFORM public.record_email_event('delivered', 'p1');
  PERFORM t.ok((SELECT status = 'delivered' AND opened_at IS NOT NULL FROM public.campaign_recipients WHERE provider_id = 'p1'), 'reports may arrive in any order');
  PERFORM public.record_email_event('bounced', 'p2', NULL, false, 'Mailbox full');
  PERFORM t.ok((SELECT s.status FROM public.subscribers s JOIN public.campaign_recipients x ON x.subscriber_id = s.id WHERE x.provider_id = 'p2') = 'active', 'a temporary bounce does not remove the subscriber');
  PERFORM public.record_email_event('bounced', 'p3', NULL, true, 'No such user');
  PERFORM t.ok((SELECT s.status FROM public.subscribers s JOIN public.campaign_recipients x ON x.subscriber_id = s.id WHERE x.provider_id = 'p3') = 'bounced', 'a permanent bounce does');
  UPDATE public.subscribers SET status = 'active' WHERE id = (SELECT subscriber_id FROM public.campaign_recipients WHERE provider_id = 'p3');
  PERFORM public.record_email_event('bounced', 'p3', NULL, true, 'No such user');
  PERFORM t.ok((SELECT s.status FROM public.subscribers s JOIN public.campaign_recipients x ON x.subscriber_id = s.id WHERE x.provider_id = 'p3') = 'active', 'a repeated old report does not undo a later resubscription');
  PERFORM public.record_email_event('complained', 'p1');
  PERFORM t.ok((SELECT s.status FROM public.subscribers s JOIN public.campaign_recipients x ON x.subscriber_id = s.id WHERE x.provider_id = 'p1') = 'complained', 'a spam complaint stops all further mail');

  PERFORM set_config('request.jwt.claim.sub', bob::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM t.ok((SELECT (total, sent, delivered, opened, bounced, complained, failed, skipped, remaining) = (11, 7, 1, 1, 2, 1, 3, 1, 0) FROM public.get_campaign_stats(c)), 'the owner sees true numbers');
  PERFORM t.throws(format('update public.campaigns set status = ''draft'' where id = %L', c), 'managed by the server', 'an account cannot reset a sent campaign');
  PERFORM t.throws(format('update public.campaigns set content = ''other'' where id = %L', c), 'can no longer be edited', 'nor rewrite it');
  PERFORM t.throws(format('update public.campaign_recipients set status = ''queued'' where campaign_id = %L', c), 'permission denied', 'nor touch its recipients');
  PERFORM t.throws(format('select public.queue_campaign(%L, %L)', c, bob), 'permission denied', 'nor call the worker''s functions');
  PERFORM t.throws('select public.record_email_event(''bounced'', ''p1'')', 'permission denied', 'nor fake delivery reports');
  PERFORM set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true);
  PERFORM t.ok((SELECT count(*) FROM public.campaign_recipients) = 0 AND NOT EXISTS (SELECT 1 FROM public.get_campaign_stats(c)), 'other accounts see none of it');
  RESET ROLE;
END $do$;

-- ===================================================
-- 6b. Accepted by the provider, but was it sent?
-- ===================================================
DO $do$
DECLARE
  carol UUID := 'cccccccc-0000-4000-8000-000000000001';
  c UUID;
  b UUID;
  ids UUID[];
  n INTEGER;
BEGIN
  INSERT INTO auth.users (id, email) VALUES (carol, 'carol@owner.test');
  INSERT INTO public.subscribers (email, name, user_id) SELECT 'q' || g || '@list.test', 'Q', carol FROM generate_series(1, 6) g;
  INSERT INTO public.campaigns (subject, content, user_id) VALUES ('S', 'B', carol) RETURNING id INTO c;
  PERFORM public.queue_campaign(c, carol);
  PERFORM public.begin_campaign_slice(c);
  SELECT array_agg(recipient_id ORDER BY email), min(batch_id::text)::uuid INTO ids, b FROM public.claim_campaign_batch(c, 6);
  -- the provider's answer had no usable id for q5 and q6
  PERFORM public.finish_campaign_batch(b, 'accepted', jsonb_build_array(
    jsonb_build_object('id', ids[1], 'provider_id', 'q-1'), jsonb_build_object('id', ids[2], 'provider_id', 'q-2'),
    jsonb_build_object('id', ids[3], 'provider_id', 'q-3'), jsonb_build_object('id', ids[4], 'provider_id', 'q-4'),
    jsonb_build_object('id', ids[5]), jsonb_build_object('id', ids[6])));
  PERFORM public.settle_campaign(c);

  -- reports about emails without an id
  PERFORM t.ok(public.record_email_event('delivered', 'late-id', 'Q5@list.test'), 'a report without a known id is matched by address');
  PERFORM t.ok((SELECT provider_id = 'late-id' AND status = 'delivered' FROM public.campaign_recipients WHERE id = ids[5]), 'which also learns the id');
  PERFORM t.ok(NOT public.record_email_event('bounced', 'something-else', 'q1@list.test', true), 'an email that has an id is never matched by address');
  PERFORM t.ok(NOT public.record_email_event('bounced', 'old-email', 'q6@list.test', true, NULL, now() - interval '5 days'), 'nor is one from another time');

  -- asking about silent ones
  SELECT count(*) INTO n FROM public.unconfirmed_recipients(10);
  PERFORM t.ok(n = 0, 'a new email gets time to be reported on');
  UPDATE public.campaign_recipients SET sent_at = now() - interval '10 minutes' WHERE campaign_id = c;
  PERFORM public.record_email_event('sent', 'q-1');
  PERFORM t.ok((SELECT status = 'sent' AND confirmed_at IS NOT NULL FROM public.campaign_recipients WHERE id = ids[1]), 'on its way: confirmed, not delivered yet');
  SELECT count(*) INTO n FROM public.unconfirmed_recipients(10);
  PERFORM t.ok(n = 3, 'only silent emails with an id are asked about');
  SELECT count(*) INTO n FROM public.unconfirmed_recipients(10);
  PERFORM t.ok(n = 0, 'and not again right away');

  PERFORM public.record_email_event('failed', 'q-2', NULL, true, 'On the blocklist');
  PERFORM t.ok((SELECT s.status FROM public.subscribers s JOIN public.campaign_recipients x ON x.subscriber_id = s.id WHERE x.id = ids[2]) = 'bounced', 'a blocked address leaves the list');
  PERFORM public.refresh_campaign(c);
  PERFORM t.ok((SELECT status = 'sent' AND recipients_count = 5 AND failed_count = 1 FROM public.campaigns WHERE id = c), 'the totals are corrected');

  PERFORM public.requeue_recipients(c, ARRAY[ids[1], ids[3], ids[4]], 'Daily limit');
  PERFORM t.ok((SELECT status = 'failed' AND recipients_count = 3 AND last_error = 'Daily limit' FROM public.campaigns WHERE id = c), 'emails that were never sent reopen the campaign, with the reason');
  PERFORM t.ok(t.count(c, 'queued') = 2 AND (SELECT status FROM public.campaign_recipients WHERE id = ids[1]) = 'sent', 'a confirmed email is never sent again');
  PERFORM public.refresh_campaign(c);
  PERFORM t.ok((SELECT last_error FROM public.campaigns WHERE id = c) = 'Daily limit', 'the reason stays until the campaign is continued');
  PERFORM t.ok(public.queue_campaign(c, carol) = '{"ok":true}'::jsonb AND public.begin_campaign_slice(c) = 'ok', 'it can be continued');
  SELECT count(*), array_agg(recipient_id) INTO n, ids FROM public.claim_campaign_batch(c, 10);
  PERFORM t.ok(n = 2, 'for those two only');
  PERFORM public.requeue_recipients(c, ids, 'x');
  PERFORM t.ok((SELECT status FROM public.campaigns WHERE id = c) = 'sending', 'a campaign that is being sent is left to its worker');
  UPDATE public.campaign_recipients SET status = 'sent' WHERE campaign_id = c AND status = 'queued';
  UPDATE public.campaigns SET stop_reason = 'Limit' WHERE id = c;
  PERFORM t.ok(public.settle_campaign(c)->>'status' = 'sending', 'a stopped campaign is not called finished before it is known who got it');
  PERFORM public.settle_campaign(c, 'Limit');
  PERFORM t.ok((SELECT status = 'failed' AND last_error = 'Limit' AND stop_reason IS NULL FROM public.campaigns WHERE id = c), 'then it ends with the reason');

  PERFORM set_config('request.jwt.claim.sub', carol::text, true);
  SET LOCAL ROLE authenticated;
  UPDATE public.campaigns SET stop_reason = 'mine' WHERE id = c;
  PERFORM t.ok((SELECT stop_reason IS NULL FROM public.campaigns WHERE id = c), 'accounts cannot set the stop reason');
  PERFORM t.throws('select * from public.unconfirmed_recipients(1)', 'permission denied', 'accounts cannot call unconfirmed_recipients');
  PERFORM t.throws(format('select public.requeue_recipients(%L, ''{}'', ''x'')', c), 'permission denied', 'nor requeue_recipients');
  PERFORM t.throws(format('select public.refresh_campaign(%L)', c), 'permission denied', 'nor refresh_campaign');
  RESET ROLE;
END $do$;

-- Two workers at once never take the same person (FOR UPDATE SKIP LOCKED is
-- exercised across connections by the function tests).

-- ===================================================
-- 7. Too many dead addresses: stop once, then trust the owner
-- ===================================================
DO $do$
DECLARE bob constant uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; c uuid;
BEGIN
  INSERT INTO public.campaigns (subject, content, user_id, status) VALUES ('Old list', 'Body', bob, 'sending') RETURNING id INTO c;
  INSERT INTO public.campaign_recipients (campaign_id, user_id, email, status)
  SELECT c, bob, 'z' || g || '@x.test', CASE WHEN g <= 19 THEN 'bounced' WHEN g <= 100 THEN 'sent' ELSE 'queued' END FROM generate_series(1, 200) g;
  PERFORM t.ok(public.begin_campaign_slice(c) = 'ok', '19 bounces in 100: carries on');
  PERFORM public.settle_campaign(c);
  UPDATE public.campaign_recipients SET status = 'bounced' WHERE campaign_id = c AND email = 'z20@x.test';
  PERFORM t.ok(public.begin_campaign_slice(c) = 'stopped', '20 bounces in 100: stops');
  PERFORM t.ok((SELECT status = 'failed' AND last_error LIKE 'Stopped after 100 emails: 20%' FROM public.campaigns WHERE id = c), 'and says why');
  PERFORM public.queue_campaign(c, bob);
  PERFORM t.ok(public.begin_campaign_slice(c) = 'ok', 'the owner can decide to go on');
END $do$;

-- A batch nobody answered, and then everybody in it leaves: must not hang
DO $do$
DECLARE dave constant uuid := 'dddddddd-dddd-dddd-dddd-dddddddddddd'; c uuid; b uuid; n int;
BEGIN
  DELETE FROM public.subscribers WHERE user_id = dave;
  INSERT INTO public.subscribers (email, name, user_id) VALUES ('one@list.test', 'O', dave), ('two@list.test', 'T', dave);
  INSERT INTO public.campaigns (subject, content, user_id) VALUES ('Small', 'Body', dave) RETURNING id INTO c;
  PERFORM public.queue_campaign(c, dave);
  SELECT batch_id INTO b FROM public.claim_campaign_batch(c, 1);
  PERFORM public.finish_campaign_batch(b, 'unknown');
  UPDATE public.subscribers SET status = 'unsubscribed' WHERE id = (SELECT subscriber_id FROM public.campaign_recipients WHERE batch_id = b);
  SELECT count(*) INTO n FROM public.claim_campaign_batch(c, 1);
  PERFORM t.ok(n = 1 AND t.count(c, 'skipped') = 1, 'an unanswered batch whose people all left does not hold up the rest');
END $do$;

-- ===================================================
-- 8. Sends that the previous version left half-done
-- ===================================================
DO $do$
DECLARE bob constant uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; c uuid;
BEGIN
  INSERT INTO public.campaigns (subject, content, user_id, status, recipients_count) VALUES ('Legacy', 'Body', bob, 'failed', 300) RETURNING id INTO c;
  PERFORM t.ok(public.queue_campaign(c, bob)->>'error' LIKE '%could mail people twice%', 'a half-sent campaign with no records is not guessed at');
  INSERT INTO public.campaigns (subject, content, user_id, status, recipients_count) VALUES ('Legacy 2', 'Body', bob, 'failed', 0) RETURNING id INTO c;
  PERFORM t.ok(public.queue_campaign(c, bob) = '{"ok":true}'::jsonb, 'one that reached nobody can simply be sent');
END $do$;

-- ===================================================
-- 9. Scheduling
-- ===================================================
DO $do$
DECLARE bob constant uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; c uuid;
BEGIN
  UPDATE public.campaigns SET status = 'sent' WHERE status IN ('sending', 'scheduled');
  INSERT INTO public.campaigns (subject, content, user_id) VALUES ('Later', 'Body', bob) RETURNING id INTO c;
  PERFORM set_config('request.jwt.claim.sub', bob::text, true);
  SET LOCAL ROLE authenticated;
  PERFORM t.ok(NOT public.scheduler_ready(), 'without a cron job, scheduling is not offered');
  PERFORM t.throws(format('select public.schedule_campaign(%L, now() + interval ''1 hour'')', c), 'not set up', 'and is refused');
  RESET ROLE;
  PERFORM t.ok((SELECT count(*) FROM public.due_campaigns(10)) = 0, 'the cron job finds nothing to do');
  SET LOCAL ROLE authenticated;
  PERFORM t.ok(public.scheduler_ready(), 'once the cron job calls, scheduling is offered');
  PERFORM t.throws(format('select public.schedule_campaign(%L, now() - interval ''1 minute'')', c), 'in the future', 'a time in the past is refused');
  PERFORM public.schedule_campaign(c, now() + interval '1 hour');
  PERFORM t.ok((SELECT status FROM public.campaigns WHERE id = c) = 'scheduled', 'a draft can be scheduled');
  PERFORM t.ok(public.unschedule_campaign(c), 'and taken back');
  PERFORM t.ok((SELECT status = 'draft' AND scheduled_for IS NULL FROM public.campaigns WHERE id = c), 'which makes it a draft again');
  PERFORM public.schedule_campaign(c, now() + interval '1 hour');
  PERFORM set_config('request.jwt.claim.sub', 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', true);
  PERFORM t.throws(format('select public.schedule_campaign(%L, now() + interval ''2 hours'')', c), 'not found', 'not by another account');
  PERFORM t.ok(NOT public.unschedule_campaign(c), 'nor cancelled by one');
  RESET ROLE;
  PERFORM t.ok((SELECT count(*) FROM public.due_campaigns(10)) = 0, 'it is not due yet');
  UPDATE public.campaigns SET scheduled_for = now() - interval '1 minute' WHERE id = c;
  PERFORM t.ok((SELECT campaign_id = c AND owner_id = bob FROM public.due_campaigns(10)), 'when its time has come the worker gets it');
  UPDATE public.campaigns SET status = 'draft', scheduled_for = NULL WHERE id = c;
  PERFORM t.ok(public.queue_campaign(c, bob, true)->>'http' = '410' AND (SELECT status FROM public.campaigns WHERE id = c) = 'draft', 'cancelled a moment before: it stays a draft');
  UPDATE public.scheduler_heartbeat SET seen_at = now() - interval '11 minutes';
  PERFORM t.ok(NOT public.scheduler_ready(), 'a cron job that stopped calling is noticed');
END $do$;

-- ===================================================
-- 10. Audit log: progress counters are not copies of the email
-- ===================================================
DO $do$
DECLARE bob constant uuid := 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb'; c uuid; n int;
BEGIN
  INSERT INTO public.campaigns (subject, content, user_id) VALUES ('Audit', 'Body', bob) RETURNING id INTO c;
  UPDATE public.campaigns SET recipients_count = 5, processing_until = now() WHERE id = c;
  SELECT count(*) INTO n FROM public.audit_logs WHERE record_id = c;
  PERFORM t.ok(n = 1, 'progress is not audited');
  UPDATE public.campaigns SET subject = 'Changed' WHERE id = c;
  SELECT count(*) INTO n FROM public.audit_logs WHERE record_id = c;
  PERFORM t.ok(n = 2, 'a change of content is');
END $do$;

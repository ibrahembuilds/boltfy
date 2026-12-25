// End-to-end tests of the edge functions: the real functions, on a real
// PostgREST and Postgres, against a stand-in for Resend (see stack.mjs).
//
//   npm run test:functions
//
// Needs psql + a Postgres server (PGHOST, PGUSER, ...), PostgREST
// (POSTGREST_BIN) and Deno (DENO_BIN).
import { createHmac } from "node:crypto";
import { after, before, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { resetDatabase, startStack } from "./stack.mjs";

const DB = process.env.STACK_DB ?? "boltfy_functions";
const ALICE = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const BOB = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";
const NEWS = "11111111-1111-1111-1111-111111111111";
const DOUBLE = "22222222-2222-2222-2222-222222222222";
const WEBHOOK_SECRET = `whsec_${Buffer.from("a-webhook-secret-for-tests").toString("base64")}`;
const FUNCTIONS_URL = "https://project.example.test/functions/v1";
const secrets = { CRON_SECRET: "cron-secret", RESEND_WEBHOOK_SECRET: WEBHOOK_SECRET, PUBLIC_FUNCTIONS_URL: FUNCTIONS_URL };

let s, alice, bob;

function fixtures() {
  s.sql(`
    truncate auth.users cascade;
    truncate public.opt_outs, public.scheduler_heartbeat;
    insert into auth.users (id, email) values ('${ALICE}', 'alice@owner.test'), ('${BOB}', 'bob@owner.test');
    insert into public.user_settings (user_id, sender_name, reply_to_email, postal_address) values ('${ALICE}', 'Alice Co', 'hello@alice.test', '1 Main St');
    insert into public.custom_forms (id, name, slug, fields, settings, user_id) values
      ('${NEWS}', 'News', 'news', '[{"id":"e","type":"email","label":"Email"},{"id":"n","type":"text","label":"Your <b>name</b>"}]',
       '{"style":{"isSubscriberForm":true},"notification_email":"alice@owner.test"}', '${ALICE}'),
      ('${DOUBLE}', 'Double', 'double', '[{"id":"e","type":"email","label":"Email"}]',
       '{"style":{"isSubscriberForm":true,"doubleOptIn":true}}', '${ALICE}');`);
  s.resend.reset();
}
const addSubscribers = (n, owner = ALICE) =>
  s.sql(`insert into public.subscribers (email, name, user_id) select 'p' || g || '@list.test', 'Person ' || g, '${owner}' from generate_series(1, ${n}) g`);
const addCampaign = (subject = "Hello", content = "Body", owner = ALICE) =>
  s.sql(`insert into public.campaigns (subject, content, user_id) values ('${subject}', '${content}', '${owner}') returning id`);
const campaign = (id) => s.rows(`select * from public.campaigns where id = '${id}'`)[0];
const send = (id, token = alice) => s.call("send-email", { action: "send-campaign", campaignId: id }, { token });
const cron = async (secret = "cron-secret") => {
  const res = await s.call("send-email", { action: "process-queue" }, { headers: { "x-cron-secret": secret } });
  await s.call("__settled", {});
  return res;
};
const submit = async (form, metadata) => {
  const res = await s.rest("rpc/submit_form", { method: "POST", body: JSON.stringify({ p_form_id: form, p_metadata: metadata }) });
  assert.equal(res.status, 200, JSON.stringify(res.data));
  return res.data;
};
const notify = (submissionId, headers) => s.call("send-email", { action: "form-notification", submissionId }, { headers });
const statusOf = (email) => s.sql(`select status from public.subscribers where email = '${email}' and user_id = '${ALICE}'`);
/** Nobody may ever get the same campaign twice. */
const assertNoDuplicates = () => {
  const all = s.resend.sent.map((e) => e.to[0]);
  assert.equal(new Set(all).size, all.length, "somebody was mailed twice");
};

before(async () => {
  resetDatabase(DB);
  s = await startStack({ db: DB, basePort: Number(process.env.STACK_PORT ?? 24400), functionEnv: secrets, quiet: !process.env.VERBOSE });
  alice = s.tokenFor(ALICE, "alice@owner.test");
  bob = s.tokenFor(BOB, "bob@owner.test");
});
after(() => s?.stop());
beforeEach(() => fixtures());

describe("form responses", () => {
  test("can be searched by what people answered, by the owner only", async () => {
    await submit(NEWS, { e: "jane@lead.test", n: "Jane 100%" });
    await submit(NEWS, { e: "omar@lead.test", n: "عمر" });
    const search = async (term, token = alice) => {
      const { status, data } = await s.rest(`form_submissions?select=*&search_text=ilike.${encodeURIComponent(`%${term}%`)}`, { token });
      assert.equal(status, 200, JSON.stringify(data));
      return data.map((r) => r.metadata.n);
    };
    assert.deepEqual(await search("JANE@lead"), ["Jane 100%"]);
    assert.deepEqual(await search("عمر"), ["عمر"]);
    assert.deepEqual(await search("0\\%"), ["Jane 100%"], "a typed % is a percent sign, not a wildcard");
    assert.equal((await search("news")).length, 2, "the name of the form counts too");
    assert.deepEqual(await search("jane", bob), []);
    const anonymous = await s.rest("form_submissions?select=*&search_text=ilike.%25jane%25");
    assert.ok(anonymous.status !== 200 || anonymous.data.length === 0);
  });
});

describe("sending a campaign", () => {
  test("reaches every active subscriber once, personally", async () => {
    addSubscribers(250);
    s.sql(`update public.subscribers set status = 'unsubscribed' where email = 'p7@list.test'`);
    const id = addCampaign("Hi {{first_name}} & co", "Dear {{name}}, hello");
    const { status, data } = await send(id);
    assert.equal(status, 200, JSON.stringify(data));
    assert.deepEqual([data.success, data.status, data.delivered, data.failed, data.remaining, data.timedOut], [true, "sent", 249, 0, 0, false]);
    assert.equal(s.resend.sent.length, 249);
    assertNoDuplicates();
    assert.equal(s.resend.deliveriesTo("p7@list.test"), 0);

    const mail = s.resend.sent.find((e) => e.to[0] === "p42@list.test");
    assert.equal(mail.subject, "Hi Person & co", "merge tags work in the subject, which is not HTML");
    assert.match(mail.html, /Dear Person 42, hello/);
    assert.match(mail.html, /1 Main St/);
    assert.equal(mail.reply_to, "hello@alice.test");
    assert.equal(mail.from, "Alice Co <noreply@mail.example.test>");
    const token = s.sql(`select unsubscribe_token from public.subscribers where email = 'p42@list.test'`);
    assert.equal(mail.headers["List-Unsubscribe"], `<${FUNCTIONS_URL}/unsubscribe?token=${token}>`);
    assert.equal(mail.headers["List-Unsubscribe-Post"], "List-Unsubscribe=One-Click");
    assert.ok(mail.html.includes(`https://app.example.test/unsubscribe?token=${token}`), "the link in the email opens the app");

    const again = await send(id);
    assert.equal(again.status, 409);
    assert.equal(s.resend.sent.length, 249, "a sent campaign cannot be sent again");
  });

  test("one malformed address does not hold back the others", async () => {
    addSubscribers(150);
    s.sql(`insert into public.subscribers (email, name, user_id) values ('a..b@list.test', 'x', '${ALICE}')`);
    const { data } = await send(addCampaign());
    assert.deepEqual([data.status, data.delivered, data.failed], ["sent", 150, 1]);
    assertNoDuplicates();
  });

  test("an address only the provider refuses is reported, the rest of its batch goes out", async () => {
    addSubscribers(20);
    const id = addCampaign();
    // passes our check, refused by the stand-in
    s.sql(`create or replace function public.is_deliverable_email(p_email text) returns boolean language sql immutable as 'select true'`);
    try {
      s.sql(`insert into public.subscribers (email, name, user_id) values ('a..b@list.test', 'x', '${ALICE}')`);
      const { data } = await send(id);
      assert.deepEqual([data.status, data.delivered, data.failed], ["sent", 20, 1]);
    } finally {
      const file = new URL("../../migrations/20261225000000_delivery_pipeline.sql", import.meta.url);
      const { readFileSync } = await import("node:fs");
      s.sql(readFileSync(file, "utf8").match(/CREATE OR REPLACE FUNCTION public\.is_deliverable_email[\s\S]*?\$\$;/)[0]);
    }
    const [bad] = s.rows(`select status, error from public.campaign_recipients where email = 'a..b@list.test'`);
    assert.equal(bad.status, "failed");
    assert.match(bad.error, /Invalid `to`/);
  });

  test("a lost reply is asked again without mailing anybody twice", async () => {
    addSubscribers(130);
    s.resend.fail({ status: 502, afterAccepting: true });
    const { data } = await send(addCampaign());
    assert.deepEqual([data.status, data.delivered], ["sent", 130]);
    assertNoDuplicates();
  });

  test("... not even when somebody unsubscribes before the repeat", async () => {
    addSubscribers(130);
    const id = addCampaign();
    s.resend.fail({ status: 502, afterAccepting: true }, ...Array(3).fill({ status: 500 }));
    const first = await send(id);
    assert.deepEqual([first.data.status, first.data.remaining], ["failed", 130]);
    assert.equal(s.resend.sent.length, 100);
    s.sql(`update public.subscribers set status = 'unsubscribed' where email = '${s.resend.sent[0].to[0]}'`);

    const second = await send(id);
    assert.deepEqual([second.data.status, second.data.delivered, second.data.failed, second.data.remaining], ["sent", 130, 0, 0]);
    assertNoDuplicates();
  });

  test("a batch without an answer is not sent again after the provider forgot its key", async () => {
    addSubscribers(130);
    const id = addCampaign();
    s.resend.fail({ status: 502, afterAccepting: true }, ...Array(3).fill({ status: 500 }));
    await send(id);
    s.resend.keys.clear();
    s.sql(`update public.campaign_recipients set batch_started_at = now() - interval '25 hours' where status = 'sending'`);
    const { data } = await send(id);
    assert.deepEqual([data.status, data.delivered, data.failed], ["sent", 30, 100]);
    assertNoDuplicates();
  });

  test("a used-up quota stops the campaign, and it continues later where it was", async () => {
    addSubscribers(250);
    const id = addCampaign();
    const quota = { status: 429, body: { name: "daily_quota_exceeded", message: "You have reached your daily email sending quota." } };
    s.resend.fail({ status: 200, pass: true }, quota);
    const stopped = await send(id);
    assert.equal(stopped.data.status, "failed");
    assert.match(stopped.data.error, /daily/i);
    const sent = s.resend.sent.length;
    assert.equal(sent, 100);
    assert.equal(stopped.data.remaining, 150);
    assert.equal(campaign(id).recipients_count, 100);

    addSubscribers(1, BOB);
    const { data } = await send(id);
    assert.deepEqual([data.status, data.delivered, data.remaining], ["sent", 250, 0]);
    assertNoDuplicates();
  });

  test("a rate limit is waited out", async () => {
    addSubscribers(3);
    s.resend.fail({ status: 429, body: { name: "rate_limit_exceeded", message: "Too many requests" } });
    const { data } = await send(addCampaign());
    assert.deepEqual([data.status, data.delivered], ["sent", 3]);
  });

  test("two clicks at once send once", async () => {
    addSubscribers(250);
    const id = addCampaign();
    const results = await Promise.all([send(id), send(id), send(id)]);
    assert.equal(s.resend.sent.length, 250);
    assertNoDuplicates();
    assert.equal(campaign(id).status, "sent");
    assert.ok(results.every((r) => r.status === 200 || r.status === 409));
  });

  test("only the owner can send, and only signed in", async () => {
    addSubscribers(2);
    const id = addCampaign();
    assert.equal((await send(id, bob)).status, 404);
    assert.equal((await send(id, null)).status, 401);
    assert.equal((await send("nonsense")).status, 400);
    assert.equal(s.resend.sent.length, 0);
    assert.equal(campaign(id).status, "draft");
  });

  test("without subscribers it stays a draft", async () => {
    const id = addCampaign();
    const { status, data } = await send(id);
    assert.equal(status, 400);
    assert.match(data.error, /no active subscribers/);
    assert.equal(campaign(id).status, "draft");
  });

  test("a big email is sent in several calls", async () => {
    addSubscribers(400);
    const id = s.sql(`insert into public.campaigns (subject, content, user_id) values ('Big', repeat('0123456789 ', 9000), '${ALICE}') returning id`);
    const first = await send(id);
    assert.deepEqual([first.data.status, first.data.timedOut], ["sending", true], "stops before the server would run out of time or memory");
    assert.ok(first.data.remaining > 0 && first.data.delivered + first.data.remaining === 400);
    const second = await send(id);
    assert.deepEqual([second.data.status, second.data.delivered], ["sent", 400]);
    assertNoDuplicates();
  });
});

describe("test email", () => {
  test("goes to the caller only", async () => {
    const { status, data } = await s.call("send-email", { action: "test-campaign", subject: "Hi {{first_name}}", content: "x", to: "victim@example.com" }, { token: alice });
    assert.deepEqual([status, data.sentTo], [200, "alice@owner.test"]);
    assert.deepEqual(s.resend.sent.map((e) => [e.to, e.subject]), [[["alice@owner.test"], "[Test] Hi Alice"]]);
  });
});

describe("after a form submission", () => {
  test("the owner is told once; links never follow the caller's Origin", async () => {
    const { submission_id: id } = await submit(NEWS, { e: "v@example.com", n: "<img src=x>" });
    await notify(id, { origin: "https://evil.example" });
    await notify(id);
    assert.equal(s.resend.sent.length, 1);
    const [mail] = s.resend.sent;
    assert.deepEqual([mail.to, mail.subject], [["alice@owner.test"], "New response: News"]);
    assert.ok(!mail.html.includes("evil.example") && mail.html.includes("https://app.example.test/forms"));
    assert.ok(!mail.html.includes("<img src=x>"));
  });

  test("double opt-in: one email, one click, then active", async () => {
    const { submission_id: id, subscription } = await submit(DOUBLE, { e: "v@example.com" });
    assert.equal(subscription, "confirm");
    await notify(id);
    await notify(id);
    assert.equal(s.resend.sent.length, 1);
    const [mail] = s.resend.sent;
    assert.deepEqual([mail.to, mail.reply_to], [["v@example.com"], "hello@alice.test"]);
    const token = mail.html.match(/https:\/\/app\.example\.test\/confirm\?token=([0-9a-f-]{36})/)[1];

    addSubscribers(1);
    await send(addCampaign("Before"));
    assert.equal(s.resend.deliveriesTo("v@example.com"), 1, "no campaign before confirming");
    const res = await s.rest("rpc/confirm_subscription", { method: "POST", body: JSON.stringify({ p_token: token }) });
    assert.deepEqual(res.data, { ok: true, sender: "Alice Co" });
    await send(addCampaign("After"));
    assert.equal(s.resend.deliveriesTo("v@example.com"), 2);
  });

  test("coming back after unsubscribing takes a click in the email, and strangers learn nothing", async () => {
    addSubscribers(1);
    s.sql(`update public.subscribers set status = 'unsubscribed' where email = 'p1@list.test'`);
    const known = await submit(NEWS, { e: "p1@list.test" });
    const unknown = await submit(NEWS, { e: "new@list.test" });
    assert.equal(known.subscription, unknown.subscription);
    assert.equal(statusOf("p1@list.test"), "unsubscribed");
    s.sql(`update public.custom_forms set settings = '{"style":{"isSubscriberForm":true}}' where id = '${NEWS}'`);
    const [a, b] = [await notify(known.submission_id), await notify(unknown.submission_id)];
    assert.deepEqual(a.data, b.data, "same answer for both");
    assert.deepEqual(s.resend.sent.map((e) => e.to[0]), ["p1@list.test"]);
  });
});

describe("unsubscribe button of the mail program", () => {
  test("POST unsubscribes, GET only opens the page", async () => {
    addSubscribers(1);
    const token = s.sql(`select unsubscribe_token from public.subscribers`);
    const get = await s.call("unsubscribe", null, { method: "GET", query: `?token=${token}` });
    assert.deepEqual([get.status, get.headers.get("location")], [303, `https://app.example.test/unsubscribe?token=${token}`]);
    assert.equal(statusOf("p1@list.test"), "active", "a link scanner unsubscribes nobody");

    const post = await s.call("unsubscribe", null, {
      query: `?token=${token}`, raw: "List-Unsubscribe=One-Click", headers: { "content-type": "application/x-www-form-urlencoded", authorization: "" },
    });
    assert.equal(post.status, 200);
    assert.equal(statusOf("p1@list.test"), "unsubscribed");
    assert.equal((await s.call("unsubscribe", null, { query: "?token=x" })).status, 400);
  });
});

describe("delivery reports", () => {
  const webhook = (event, { secret = WEBHOOK_SECRET, at = Date.now() } = {}) => {
    const raw = JSON.stringify(event);
    const id = "msg_1", ts = String(Math.floor(at / 1000));
    const signature = createHmac("sha256", Buffer.from(secret.slice(6), "base64")).update(`${id}.${ts}.${raw}`).digest("base64");
    return s.call("resend-webhook", null, { raw, headers: { authorization: "", "svix-id": id, "svix-timestamp": ts, "svix-signature": `v1,${signature}` } });
  };
  const report = (type, mail, data = {}) => ({ type, created_at: "2026-12-25T10:00:00.000Z", data: { email_id: mail.id, to: mail.to, ...data } });

  test("bounces and complaints take people off the list", async () => {
    addSubscribers(4);
    const id = addCampaign();
    await send(id);
    const [a, b, c, d] = s.resend.sent;
    assert.deepEqual((await webhook(report("email.delivered", a))).data, { recorded: true });
    await webhook(report("email.bounced", b, { bounce: { type: "Permanent", subType: "General", message: "No such user" } }));
    await webhook(report("email.bounced", c, { bounce: { type: "Transient", subType: "MailboxFull", message: "Full" } }));
    await webhook(report("email.complained", d));
    assert.deepEqual([a, b, c, d].map((m) => statusOf(m.to[0])), ["active", "bounced", "active", "complained"]);

    const stats = await s.rest("rpc/get_campaign_stats", { method: "POST", body: "{}", token: alice });
    assert.equal(stats.data[0].campaign_id, id);
    assert.deepEqual([stats.data[0].sent, stats.data[0].delivered, stats.data[0].bounced, stats.data[0].complained], [4, 1, 2, 1]);

    s.resend.reset();
    await send(addCampaign("Next"));
    assert.deepEqual(s.resend.sent.map((e) => e.to[0]).sort(), [a.to[0], c.to[0]].sort());
  });

  test("forged, old and unrelated reports change nothing", async () => {
    addSubscribers(1);
    await send(addCampaign());
    const bounce = report("email.bounced", s.resend.sent[0], { bounce: { type: "Permanent" } });
    assert.equal((await webhook(bounce, { secret: `whsec_${Buffer.from("wrong").toString("base64")}` })).status, 401);
    assert.equal((await webhook(bounce, { at: Date.now() - 6 * 60_000 })).status, 401);
    assert.equal(statusOf("p1@list.test"), "active");
    assert.deepEqual((await webhook({ type: "contact.created", data: { id: "x" } })).data, { ignored: true });
    assert.deepEqual((await webhook(report("email.bounced", { id: "unknown", to: [] }))).data, { recorded: false });
  });
});

describe("cron job", () => {
  test("sends what is due, once, and nothing without the secret", async () => {
    addSubscribers(3);
    assert.equal((await cron("wrong")).status, 401);
    assert.equal((await s.rest("rpc/scheduler_ready", { method: "POST", body: "{}", token: alice })).data, false);
    assert.equal((await cron()).status, 202);
    assert.equal((await s.rest("rpc/scheduler_ready", { method: "POST", body: "{}", token: alice })).data, true);

    const id = addCampaign("Later");
    const at = new Date(Date.now() + 3_600_000).toISOString();
    const scheduled = await s.rest("rpc/schedule_campaign", { method: "POST", body: JSON.stringify({ p_campaign_id: id, p_at: at }), token: alice });
    assert.ok(scheduled.status < 300, JSON.stringify(scheduled.data));
    await cron();
    assert.equal(s.resend.sent.length, 0, "not before its time");
    s.sql(`update public.campaigns set scheduled_for = now() - interval '1 minute' where id = '${id}'`);
    await Promise.all([cron(), cron()]);
    assert.equal(s.resend.sent.length, 3);
    assert.equal(campaign(id).status, "sent");
    await cron();
    assert.equal(s.resend.sent.length, 3);
  });

  test("finishes what a closed browser left, and waits out an outage", async () => {
    addSubscribers(3);
    const id = addCampaign();
    s.sql(`select public.queue_campaign('${id}', '${ALICE}')`);
    s.resend.fail(...Array(4).fill({ status: 503 }));
    await cron();
    assert.equal(campaign(id).status, "sending", "an outage is not the end");
    await cron();
    assert.equal(campaign(id).status, "sent");
    assert.equal(s.resend.sent.length, 3);
    assert.equal(s.resend.sent[0].reply_to, "hello@alice.test");
  });

  test("a scheduled campaign without subscribers ends with the reason", async () => {
    const id = addCampaign();
    s.sql(`update public.campaigns set status = 'scheduled', scheduled_for = now() - interval '1 minute' where id = '${id}'`);
    await cron();
    assert.deepEqual([campaign(id).status, campaign(id).last_error], ["failed", "You have no active subscribers."]);
  });
});

describe("deleting an account", () => {
  test("removes everything, including delivery records", async () => {
    addSubscribers(2);
    await send(addCampaign());
    await submit(DOUBLE, { e: "v@example.com" });
    const { status, data } = await s.call("delete-account", { email: "alice@owner.test" }, { token: alice });
    assert.equal(status, 200, JSON.stringify(data));
    for (const table of ["custom_forms", "user_settings", "campaigns", "campaign_recipients", "subscribers", "subscription_confirmations", "opt_outs", "form_submissions", "audit_logs"]) {
      assert.equal(s.sql(`select count(*) from public.${table} where user_id = '${ALICE}'`), "0", table);
    }
  });
});

describe("a server that is not fully set up", () => {
  test("says so, and never pretends to have sent", async () => {
    addSubscribers(2);
    const id = addCampaign();
    const bare = await startStack({
      db: DB, basePort: Number(process.env.STACK_PORT ?? 24400) + 10,
      functionEnv: { RESEND_API_KEY: undefined, APP_URL: undefined, CRON_SECRET: undefined, RESEND_WEBHOOK_SECRET: undefined },
    });
    try {
      const res = await bare.call("send-email", { action: "send-campaign", campaignId: id }, { token: alice, headers: { origin: "https://app.example.test" } });
      assert.equal(res.status, 200, JSON.stringify(res.data));
      assert.deepEqual([res.data.dryRun, res.data.success, campaign(id).status], [true, false, "draft"]);
      assert.equal((await bare.call("send-email", { action: "process-queue" }, { headers: { "x-cron-secret": "" } })).status, 503);
      assert.equal((await bare.call("resend-webhook", {})).status, 500);
      assert.equal(bare.resend.requests.length, 0);
    } finally {
      bare.stop();
    }
  });
});

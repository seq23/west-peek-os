/**
 * MINUTES SAVED, PER SCHEDULED JOB (the owner's operating map, build step 5, 16 Dec 2026: "a run and cost log in both
 * OSes: minutes saved per agent, with a daily total in the morning email").
 *
 * The estimated minutes of partner time a job saves on a day it ran clean at least once, counted once a day however
 * often it runs. They are estimates and the email says so; change a number here with its reason. A job not listed
 * still counts its runs and cost, and the email names how many jobs have no estimate yet. Plumbing (calendar sync,
 * sweeps, purges) is left out on purpose: it saves no one a task they would otherwise do by hand.
 */
export interface MinutesEstimate { minutes: number; why: string }

export const MINUTES_SAVED: Readonly<Record<string, MinutesEstimate>> = Object.freeze({
  wren_daily_wake: { minutes: 15, why: "Sequoia's daily read of what moved, what needs her and what Wren did" },
  injection_canary: { minutes: 10, why: "sending a trick email by hand and checking nothing acted on it" },
  wren_weekly_learn: { minutes: 15, why: "a weekly look back at what worked, done by hand" },
  meeting_brief: { minutes: 20, why: "reading up on the people and the thread before each meeting" },
  deck_reading: { minutes: 15, why: "a first read and notes on each deck that arrived" },
  meet_ingest: { minutes: 10, why: "writing up a call's notes and follow-ups" },
  wednesday_prep: { minutes: 30, why: "pulling the Wednesday sync packets together" },
  tlc_daily: { minutes: 20, why: "the club's booking packs, swap flags and go-ahead checks" },
  tlc_brand_batch: { minutes: 30, why: "the weekly sponsor brand batch for the club" },
  tlc_topics: { minutes: 30, why: "picking and writing up three topics ahead" },
  tlc_trend_story: { minutes: 60, why: "the quarterly trend story for the club" },
  fund_first_close_readiness: { minutes: 30, why: "the weekly first-close readiness check for Fund I" },
  productions_hire_search: { minutes: 30, why: "the weekly hire search for West Peek Productions (Scooter's time)" },
  productions_monthly: { minutes: 30, why: "the month in one note for West Peek Productions (Scooter's time)" },
});

import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { test } from 'node:test';
import { filterDisciplineLabels, filterTypeLabels, isDeadlineOpen, isOnLookalikeHost, isRecentlyClosed, listingRegions, RECENTLY_CLOSED_DAYS } from '../src/listing-rules.ts';

const listingsUrl = new URL('../src/listings.json', import.meta.url);
const listings = JSON.parse(await readFile(listingsUrl, 'utf8'));
const requiredFields = [
  'name',
  'type',
  'discipline',
  'deadline',
  'fee',
  'feeCondition',
  'award',
  'eligibility',
  'link',
  'verified',
  'note',
];

function localDateKey(date = new Date()) {
  const year = date.getFullYear();
  const month = String(date.getMonth() + 1).padStart(2, '0');
  const day = String(date.getDate()).padStart(2, '0');
  return `${year}-${month}-${day}`;
}

function isRealCalendarDate(value) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  // JavaScript normalizes impossible dates, so comparing the result catches values like February 30.
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

test('every listing includes all required fields in the expected format', () => {
  assert.ok(Array.isArray(listings) && listings.length > 0, 'listings.json should contain a list');

  for (const [index, listing] of listings.entries()) {
    for (const field of requiredFields) {
      assert.ok(Object.hasOwn(listing, field), `Listing ${index + 1} is missing "${field}"`);
    }
    assert.equal(typeof listing.name, 'string', `Listing ${index + 1} needs a name`);
    assert.equal(typeof listing.type, 'string', `Listing ${index + 1} needs a type`);
    assert.ok(Array.isArray(listing.discipline) && listing.discipline.length > 0, `Listing ${index + 1} needs at least one discipline`);
    assert.ok(listing.deadline === 'rolling' || isRealCalendarDate(listing.deadline), `Listing ${index + 1} has an invalid deadline`);
    assert.equal(typeof listing.fee, 'number', `Listing ${index + 1} needs a numeric fee`);
    assert.equal(typeof listing.feeCondition, 'string', `Listing ${index + 1} needs a text "feeCondition" (empty string when the call is free with no conditions)`);
    assert.ok(listing.feeCondition === '' || listing.fee === 0, `Listing ${index + 1} states a fee condition but also charges a fee`);
    for (const field of ['award', 'eligibility', 'link', 'verified', 'note']) {
      assert.equal(typeof listing[field], 'string', `Listing ${index + 1} needs a text "${field}"`);
    }
    assert.ok(isRealCalendarDate(listing.verified), `Listing ${index + 1} has an invalid verified date`);
    // Optional text fields: when one is present it must say something.
    for (const field of ['disclaimer', 'pays', 'aiPolicy', 'studentNote']) {
      if (Object.hasOwn(listing, field)) {
        assert.ok(typeof listing[field] === 'string' && listing[field].trim().length > 0, `Listing ${index + 1} has an empty ${field}`);
      }
    }
  }
});

test('every official link starts with https', () => {
  for (const listing of listings) {
    assert.ok(listing.link.startsWith('https://'), `${listing.name} must use an https link`);
  }
});

test('every open listing was verified within the last 45 days', () => {
  // Closed listings are kept for the "Recently closed" section and are not re-checked: their
  // date shows when they were last verified, before the deadline.
  const today = new Date();
  today.setUTCHours(0, 0, 0, 0);
  const oldestAllowed = today.getTime() - 45 * 24 * 60 * 60 * 1000;
  const todayKey = localDateKey();

  for (const listing of listings.filter((l) => isDeadlineOpen(l.deadline, todayKey))) {
    const verifiedTime = new Date(`${listing.verified}T00:00:00.000Z`).getTime();
    assert.ok(
      verifiedTime <= today.getTime() && verifiedTime >= oldestAllowed,
      `${listing.name} was verified on ${listing.verified}, outside the last 45 days`,
    );
  }
});

test('past-deadline listings are excluded from the open list and kept as recently closed', () => {
  const todayKey = localDateKey();
  const displayed = listings.filter((listing) => isDeadlineOpen(listing.deadline, todayKey));

  assert.equal(isDeadlineOpen('2000-01-01', todayKey), false, 'a past deadline should be closed');
  assert.equal(isDeadlineOpen(todayKey, todayKey), true, 'a deadline today is still open');
  assert.ok(
    displayed.every((listing) => listing.deadline === 'rolling' || listing.deadline >= todayKey),
    'the displayed list should not include a past deadline',
  );
  // A closed listing is shown under "Recently closed" for RECENTLY_CLOSED_DAYS, then hidden.
  assert.equal(isRecentlyClosed(todayKey, todayKey), false, 'a deadline today is not closed yet');
  assert.equal(isRecentlyClosed('rolling', todayKey), false, 'rolling calls never close by date');
  assert.equal(isRecentlyClosed('2000-01-01', todayKey), false, 'a long-closed listing is not shown');
  assert.equal(isRecentlyClosed('2026-11-04', '2026-11-05'), true, 'closed yesterday is shown');
  assert.equal(isRecentlyClosed('2026-08-07', '2026-11-05'), true, `closed ${RECENTLY_CLOSED_DAYS} days ago is still shown`);
  assert.equal(isRecentlyClosed('2026-08-06', '2026-11-05'), false, `closed ${RECENTLY_CLOSED_DAYS + 1} days ago is not shown`);
});

test('every listing type and discipline is available in the filters', () => {
  const knownTypes = new Set(filterTypeLabels.slice(1).map((type) => type.toLowerCase()));
  const knownDisciplines = new Set(filterDisciplineLabels.slice(1));

  for (const listing of listings) {
    assert.ok(knownTypes.has(listing.type), `${listing.name} has a type the filters do not know: ${listing.type}`);
    for (const discipline of listing.discipline) {
      assert.ok(knownDisciplines.has(discipline), `${listing.name} has a discipline the filters do not know: ${discipline}`);
    }
  }
});

test('every open listing has a career-stage tag the filter understands', () => {
  const today = new Date().toISOString().slice(0, 10);
  for (const listing of listings) {
    if (Object.hasOwn(listing, 'stage')) {
      assert.ok(['early', 'open', 'established'].includes(listing.stage), `${listing.name} has an unknown stage "${listing.stage}"`);
    } else {
      assert.ok(listing.deadline !== 'rolling' && listing.deadline < today, `${listing.name} is open but has no "stage" tag`);
    }
  }
});

test('every listing region is one the "Where you live" filter understands', () => {
  for (const listing of listings) {
    if (Object.hasOwn(listing, 'region')) {
      assert.ok(listingRegions.includes(listing.region), `${listing.name} has an unknown region "${listing.region}"`);
    }
    if (Object.hasOwn(listing, 'regionNote')) {
      assert.equal(listing.region, 'UK', `${listing.name} has a regionNote, which only UK listings use`);
      assert.ok(typeof listing.regionNote === 'string' && listing.regionNote.trim().length > 0, `${listing.name} has an empty regionNote`);
    }
  }
});

test('no listing links to a free-hosting address that copycat pages use', () => {
  assert.ok(isOnLookalikeHost('https://bbc-writers.pages.dev/open-call'), 'the check itself must catch pages.dev');
  assert.ok(!isOnLookalikeHost('https://www.bbc.co.uk/writers'), 'a real domain must pass');
  for (const listing of listings) {
    assert.ok(!isOnLookalikeHost(listing.link), `${listing.name} links to a free-hosting address (${listing.link}); use the organization's own domain`);
  }
});

test('every UK listing names a UK place in who can apply', () => {
  // Catches a US call tagged UK by mistake, which would show it to the wrong visitors.
  const ukPlaces = /\b(UK|United Kingdom|England|Scotland|Wales|Northern Ireland|Britain|British)\b/;
  for (const listing of listings.filter((item) => item.region === 'UK')) {
    assert.match(listing.eligibility, ukPlaces, `${listing.name} is tagged UK but its eligibility names no UK place`);
  }
});

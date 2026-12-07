import assert from "node:assert/strict";
import { test } from "node:test";
import { ownerScorer, type MatchRecord } from "../../src/matches/owner-scorer.ts";

const john: MatchRecord = {
  id: "SP000001",
  firstName: "John",
  lastName: "Adebayo",
  dateOfBirth: "1990-05-12",
  contact: "TEST-CONTACT-000001",
};
const jon: MatchRecord = { ...john, id: "SP000951", firstName: "Jon" };

test("name scoring splits points between first name and surname", () => {
  assert.deepEqual(ownerScorer(john, jon), {
    firstNamePoints: 15,
    lastNamePoints: 20,
    exactFullName: false,
  });
});

test("missing and blank names award no points and prevent an exact match", () => {
  assert.deepEqual(ownerScorer({ ...john, firstName: null }, { ...jon, firstName: " \t " }), {
    firstNamePoints: 0,
    lastNamePoints: 20,
    exactFullName: false,
  });
  assert.deepEqual(ownerScorer(john, { ...jon, firstName: "John", lastName: "---" }), {
    firstNamePoints: 20,
    lastNamePoints: 0,
    exactFullName: false,
  });
});

test("name cleanup collapses whitespace and preserves word boundaries", () => {
  const left = { ...john, firstName: "  MARY\t ANN " };
  assert.deepEqual(ownerScorer(left, { ...jon, firstName: "Mary Ann" }), {
    firstNamePoints: 20,
    lastNamePoints: 20,
    exactFullName: true,
  });
  assert.deepEqual(ownerScorer(left, { ...jon, firstName: "Maryann" }), {
    firstNamePoints: 17.5,
    lastNamePoints: 20,
    exactFullName: false,
  });
});

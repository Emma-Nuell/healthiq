export type MatchRecord = {
  id: string;
  firstName: string | null;
  lastName: string | null;
  dateOfBirth: string | null;
  contact: string | null;
};

export type NameEvidence = {
  // Award zero for a component when either corresponding input is missing or blank.
  firstNamePoints: number;
  lastNamePoints: number;
  exactFullName: boolean;
  explanation?: string;
};

export type NameScorer = (
  left: MatchRecord,
  right: MatchRecord,
) => NameEvidence;

const normalizeName = (value: string | null): string => {
  return (value ?? "")
    .toLowerCase()
    .normalize("NFD")
    .replace(/[^\p{L}\p{M}\s]/gu, "")
    .replace(/\s+/g, " ")
    .trim();
};

const editDistance = (left: string, right: string): number => {
  const m = left.length;
  const n = right.length;

  // Create a (m + 1) x (n + 1) matrix
  const dp: number[][] = Array.from({ length: m + 1 }, () =>
    Array(n + 1).fill(0),
  );

  // Base cases: transforming to/from an empty string
  for (let i = 0; i <= m; i++) dp[i][0] = i;
  for (let j = 0; j <= n; j++) dp[0][j] = j;

  // Fill the matrix
  for (let i = 1; i <= m; i++) {
    for (let j = 1; j <= n; j++) {
      const cost = left[i - 1] === right[j - 1] ? 0 : 1;

      dp[i][j] = Math.min(
        dp[i - 1][j] + 1, // Deletion
        dp[i][j - 1] + 1, // Insertion
        dp[i - 1][j - 1] + cost, // Substitution
      );
    }
  }

  return dp[m][n];
};

const MAX_NAME_PART_POINTS = 20;

const scoreNamePart = (left: string, right: string): number => {
  if (left === "" || right === "") return 0;
  if (left === right) return MAX_NAME_PART_POINTS;

  const maxLength = Math.max(left.length, right.length);
  const similarity = 1 - editDistance(left, right) / maxLength;
  return Number((similarity * MAX_NAME_PART_POINTS).toFixed(2));
};

export const ownerScorer: NameScorer = (left, right) => {
  const leftFirst = normalizeName(left.firstName);
  const rightFirst = normalizeName(right.firstName);
  const leftLast = normalizeName(left.lastName);
  const rightLast = normalizeName(right.lastName);

  return {
    firstNamePoints: scoreNamePart(leftFirst, rightFirst),
    lastNamePoints: scoreNamePart(leftLast, rightLast),
    exactFullName:
      leftFirst !== "" &&
      leftLast !== "" &&
      leftFirst === rightFirst &&
      leftLast === rightLast,
  };
};

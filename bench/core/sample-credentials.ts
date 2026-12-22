/**
 * Made-up values in common credential formats, for tests. The parts are
 * joined here so that secret scanners don't report this file.
 */
const LETTERS = "abcdefghijklmnopqrstuvwxyz0123456789";
const JWT = ["eyJhbGciOiJIUzI1NiJ9", "eyJzdWIiOiIxMjM0In0", "a1-B2_c3"].join(
  ".",
);

export const SAMPLE_CREDENTIALS = {
  "a GitHub personal token": ["ghp", LETTERS].join("_"),
  "a GitHub OAuth token": ["gho", LETTERS].join("_"),
  "a GitHub user token": ["ghu", LETTERS].join("_"),
  "a GitHub refresh token": ["ghr", LETTERS].join("_"),
  "a GitHub fine-grained token": ["github", "pat", "11ABCDEFG0", LETTERS].join(
    "_",
  ),
  "a GitHub installation token": ["ghs", "1234567", JWT].join("_"),
  "an AWS access key ID": ["AKIA", "ABCDEFGHIJKLMNOP"].join(""),
  "a temporary AWS access key ID": ["ASIA", "ABCDEFGHIJKLMNOP"].join(""),
  "a Stripe secret key": ["sk", "live", LETTERS].join("_"),
  "a Stripe restricted key": ["rk", "test", LETTERS].join("_"),
  "a Stripe organization key": ["sk", "org", "live", LETTERS].join("_"),
  "a Stripe webhook secret": ["whsec", LETTERS].join("_"),
  "a Slack bot token": ["xoxb", "123456789012", LETTERS].join("-"),
  "a rotated Slack token": ["xoxe.xoxp", "1", LETTERS].join("-"),
  "a Slack app token": ["xapp", "1", "A0123456789", LETTERS].join("-"),
  "a Slack cookie": ["xoxd", `${LETTERS}/+%2F${LETTERS}`].join("-"),
  "a Slack workflow token": ["xwfp", "123456789012", LETTERS].join("-"),
  "a JWT": JWT,
} as const;

// Turns what gripping.js found into lines for the list of checks. On its own because the server uses it too.
const list = (words) => new Intl.ListFormat('en').format(words);

export const asChecks = (tried) => tried.flatMap(({ name, fits, summary, leftBehind: left }) => [
  { level: fits ? 'pass' : 'warn', title: fits ? `${name} fits a hand` : `${name} doesn't suit every hand`, detail: summary },
  ...(left ? [{ level: 'warn', title: `${list(left)} would be left behind`, detail: `Picking it up by the ${name.toLowerCase()} leaves ${left.length === 1 ? 'this' : 'these'} on the table. Anything glued, screwed or pressed on needs a fixed joint.` }] : []),
]);

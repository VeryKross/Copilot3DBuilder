/** What's needed to build a design, with numbered copies such as "Hook 1" and "Hook 2" counted together. Used by the movie and the PDF. */
export function needs({ parts, supplies }) {
  const plain = (name) => name.replace(/ \d+$/, '');
  const made = [...Map.groupBy(parts, (p) => `${plain(p.name)}|${p.make}`).values()]
    .map((l) => ({ name: l.length > 1 ? plain(l[0].name) : l[0].name, count: String(l.length), color: l[0].color, note: l[0].make === 'buy' ? 'bought' : '' }));
  return [...made, ...supplies.map((s) => ({ name: s.name, count: s.quantity, note: s.note }))];
}

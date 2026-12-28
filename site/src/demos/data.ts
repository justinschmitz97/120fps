import { pathOf } from "../patterns";

const FIRST =
  "Mara,Jonas,Elif,Noah,Ines,Tariq,Lena,Oskar,Aiko,Pablo,Freya,Amir,Clara,Dario,Hanna,Ivo,Jana,Kofi,Leila,Mateo,Nora,Omar,Paula,Quinn,Rosa,Samir,Tilda,Ugo,Vera,Yusuf";
const LAST =
  "Lindqvist,Moreau,Yılmaz,Okafor,García,Haddad,Schäfer,Nyström,Tanaka,Ibáñez,Dahl,Rahimi,Novák,Conti,Bergström,Marković,Kovač,Mensah,Farsi,Peña,Holm,Aziz,Brandt,Ward,Vidal,Nasser,Åberg,Ricci,Petrov,Demir";

const names = FIRST.split(",").flatMap((first) =>
  LAST.split(",").flatMap((last) => ["", "A. ", "K. "].map((initial) => `${first} ${initial}${last}`)),
);

// 1,009 shares no factor with 2,700, so every name comes up once, in mixed order
export const customers = names.map((_, i) => ({ id: i, name: names[(i * 1009) % names.length] }));

const withoutAccents = (name: string) => name.normalize("NFD").replace(/\p{M}/gu, "");

export const guests = Array.from({ length: 600 }, (_, i) => {
  const isRepeated = i % 7 === 6;
  const { name } = customers[isRepeated ? i - 6 : i];
  return { id: i, name: isRepeated ? withoutAccents(name).toUpperCase() : name };
});

export const icons = Array.from({ length: 1500 }, (_, i) => {
  const bits = (i * 7919 + 4321) % 32768;
  const rows = Array.from({ length: 5 }, (_, y) => {
    const [a, b, c] = [0, 1, 2].map((x) => ((bits >> (y * 3 + x)) & 1 ? "#" : "."));
    return a + b + c + b + a;
  });
  return { id: i, path: pathOf(rows) };
});

const CHAT = [
  ["Mara", "Did you see the new build? It opens in half the time."],
  ["You", "Not yet. Is it on staging already?"],
  ["Mara", "Since this morning. Try the table with all customers."],
  ["You", "Nice! It still jumps when I sort by date, though."],
  ["Mara", "I know. I can look at it after lunch."],
  ["You", "Please do, Ines wants to show it on Thursday."],
  ["Mara", "Then let me fix it before we celebrate."],
];

export const messages = Array.from({ length: 500 }, (_, i) => {
  const [author, text] = CHAT[i % CHAT.length];
  return { id: i, author, text, sentAt: new Date(2026, 10, 1, 9, i * 47) };
});

export const tickets = customers.slice(0, 500).map(({ id, name }) => ({ id, name, price: 29 + (id % 5) * 12 }));

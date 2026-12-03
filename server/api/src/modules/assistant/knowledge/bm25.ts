/**
 * Keyword retrieval (Okapi BM25) over the assistant's small knowledge corpus.
 * No vector database: a few hundred short passages are searched in memory.
 */
const stopWords = new Set(
  "a an and are as at be by can could do does for from how i in is it me my of on or our please show tell that the this to we what where which who why will with you your".split(
    " ",
  ),
);

/** Light English stemming: enough to match "invoices"/"invoice", "approving"/"approve", "created"/"create". */
function stem(word: string) {
  if (word.length > 5 && word.endsWith("ies")) return word.slice(0, -3) + "y";
  if (word.length > 5 && word.endsWith("ing")) return word.slice(0, -3);
  if (word.length > 4 && word.endsWith("ed")) return word.slice(0, -2);
  if (word.length > 4 && word.endsWith("es") && !word.endsWith("ses")) return word.slice(0, -2);
  if (word.length > 3 && word.endsWith("s") && !word.endsWith("ss")) return word.slice(0, -1);
  return word;
}

export function tokens(text: string): string[] {
  return text
    .toLowerCase()
    .normalize("NFKD")
    .replace(/[^a-z0-9]+/g, " ")
    .split(" ")
    .filter((word) => word.length > 1 && !stopWords.has(word))
    .map(stem);
}

export class Bm25Index<T extends { id: string }> {
  private readonly documents: { item: T; terms: Map<string, number>; length: number }[];
  private readonly documentFrequency = new Map<string, number>();
  private readonly averageLength: number;

  constructor(
    items: readonly T[],
    text: (item: T) => string,
    private readonly k1 = 1.2,
    private readonly b = 0.75,
  ) {
    this.documents = items.map((item) => {
      const words = tokens(text(item));
      const terms = new Map<string, number>();
      for (const word of words) terms.set(word, (terms.get(word) ?? 0) + 1);
      for (const word of terms.keys()) this.documentFrequency.set(word, (this.documentFrequency.get(word) ?? 0) + 1);
      return { item, terms, length: words.length };
    });
    this.averageLength =
      this.documents.reduce((sum, document) => sum + document.length, 0) / Math.max(1, this.documents.length);
  }

  search(query: string, limit: number): { item: T; score: number }[] {
    const words = [...new Set(tokens(query))];
    const count = this.documents.length;
    return this.documents
      .map(({ item, terms, length }) => {
        let score = 0;
        for (const word of words) {
          const frequency = terms.get(word);
          if (!frequency) continue;
          const documents = this.documentFrequency.get(word) ?? 0;
          const idf = Math.log(1 + (count - documents + 0.5) / (documents + 0.5));
          score +=
            (idf * frequency * (this.k1 + 1)) /
            (frequency + this.k1 * (1 - this.b + (this.b * length) / this.averageLength));
        }
        return { item, score };
      })
      .filter((hit) => hit.score > 0)
      .sort((left, right) => right.score - left.score)
      .slice(0, limit);
  }
}

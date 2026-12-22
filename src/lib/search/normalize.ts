// Search text normalisation (SN-2). Pure. The indexer and the query both call this,
// so a word always matches the way it was indexed.
export const MAX_QUERY_CHARS = 200;
export const MAX_QUERY_WORDS = 8;

/**
 * NFC/NFD folding, lowercase, Devanagari nukta removed (क़ = क), chandrabindu = anusvara (ँ = ं),
 * ZWJ/ZWNJ removed, danda and all punctuation turned into spaces, accents on Latin letters dropped.
 */
export function normalizeSearchText(input: string): string {
  return input
    .normalize("NFD") // splits precomposed nukta letters (U+0958..095F) and accented Latin
    .replace(/[\u200b-\u200d\u2060\ufeff]/g, "") // zero-width joiners and spaces
    .replace(/[\u093c\u0300-\u036f]/g, "") // nukta, Latin combining accents
    .replace(/\u0901/g, "\u0902") // chandrabindu -> anusvara
    .normalize("NFC")
    .toLowerCase()
    .replace(/[^\p{L}\p{M}\p{N}]+/gu, " ") // danda (U+0964/0965) and punctuation are not letters
    .trim();
}

export const splitWords = (normalized: string): string[] => (normalized ? normalized.split(" ") : []);

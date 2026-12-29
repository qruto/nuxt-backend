/** Names that keep their capitals wherever they stand. */
export declare const PROPER_NOUNS: string[]

/** The most a page asks of its reader at once: words in a sentence, sentences in a paragraph, lines in a sample. */
export declare const LIMITS: { sentence: number, paragraph: number, sample: number }

/** Sentence case for one line of title text. */
export declare function sentenceCase(text: string): string

/** The file's text in house style. */
export declare function styled(file: string, text: string): string

/** What goes over LIMITS in a hand-written page, and its filler words, as `<line>: <what>`. */
export declare function wordy(file: string, text: string): string[]

/** Every hand-written docs file the style applies to, repo-relative. */
export declare function styledFiles(): string[]

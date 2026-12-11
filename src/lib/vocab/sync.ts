import { ankiFields, type VocabCard } from "./card";

export const ANKI_CONNECT_VERSION = 6;
export const ANKI_TAG = "quiosco";

interface AnkiInput {
  fetch: typeof fetch;
  ankiUrl: string;
  deck: string;
  model: string;
  cards: readonly VocabCard[];
}

interface AnkiNoteInfo {
  noteId: number;
  cards: number[];
  fields: { Word?: { value?: string } };
}

async function readJson(response: Response): Promise<unknown> {
  if (!response.ok) {
    throw new Error(`vocab sync failed: HTTP ${response.status}`);
  }
  return response.json() as Promise<unknown>;
}

async function ankiInvoke(
  fetchImpl: typeof fetch,
  ankiUrl: string,
  action: string,
  params: Record<string, unknown>,
): Promise<unknown> {
  const response = await fetchImpl(ankiUrl, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ action, version: ANKI_CONNECT_VERSION, params }),
  });
  const body = (await readJson(response)) as {
    result?: unknown;
    error?: string | null;
  };
  if (body.error) throw new Error(body.error);
  return body.result;
}

function ankiWord(card: VocabCard): string {
  return card.headword || card.word;
}

function sameWord(stored: string | undefined, wanted: string): boolean {
  return stored?.toLocaleLowerCase() === wanted.toLocaleLowerCase();
}

function duplicateError(error: unknown): boolean {
  return (
    error instanceof Error && error.message.toLowerCase().includes("duplicate")
  );
}

async function findNote(
  input: AnkiInput,
  word: string,
): Promise<AnkiNoteInfo | undefined> {
  const found = (await ankiInvoke(input.fetch, input.ankiUrl, "findNotes", {
    query: `Word:"${word.replaceAll('"', "")}"`,
  })) as number[];
  if (found.length === 0) return undefined;
  const notes = (await ankiInvoke(input.fetch, input.ankiUrl, "notesInfo", {
    notes: found,
  })) as AnkiNoteInfo[];
  return notes.find((note) => sameWord(note.fields.Word?.value, word));
}

async function updateNote(
  input: AnkiInput,
  noteId: number,
  card: VocabCard,
): Promise<void> {
  await ankiInvoke(input.fetch, input.ankiUrl, "updateNoteFields", {
    note: { id: noteId, fields: ankiFields(card) },
  });
}

export async function upsertAnki(
  input: AnkiInput,
): Promise<{ created: number; updated: number }> {
  let created = 0;
  let updated = 0;
  for (const card of input.cards) {
    const wanted = ankiWord(card);
    const existing = await findNote(input, wanted);
    if (existing) {
      await updateNote(input, existing.noteId, card);
      updated += 1;
      continue;
    }
    try {
      const noteId = (await ankiInvoke(input.fetch, input.ankiUrl, "addNote", {
        note: {
          deckName: input.deck,
          modelName: input.model,
          fields: ankiFields(card),
          tags: [ANKI_TAG],
          options: { allowDuplicate: false, duplicateScope: "deck" },
        },
      })) as number;
      const [added] = (await ankiInvoke(
        input.fetch,
        input.ankiUrl,
        "notesInfo",
        { notes: [noteId] },
      )) as AnkiNoteInfo[];
      await ankiInvoke(input.fetch, input.ankiUrl, "changeDeck", {
        cards: added?.cards ?? [],
        deck: input.deck,
      });
      created += 1;
    } catch (error) {
      if (!duplicateError(error)) throw error;
      const again = await findNote(input, wanted);
      if (!again) throw error;
      await updateNote(input, again.noteId, card);
      updated += 1;
    }
  }
  return { created, updated };
}

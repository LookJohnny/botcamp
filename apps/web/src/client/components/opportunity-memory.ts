import { changeShelf, emptyShelf, type PrivateShelf, type ShelfChange } from "@botcamp/contracts";

export { changeShelf, emptyShelf, findReminder, shelfScope } from "@botcamp/contracts";
export type { CollaborationMemo, LocalGoal, PartnerNote, PrivateShelf, ShelfChange } from "@botcamp/contracts";

interface ShelfResult {
  shelf: PrivateShelf;
  notesChanged: boolean;
}

// Atomic read/modify/write prevents late history refreshes from overwriting a forget action.
// There is intentionally no server fallback and no dependency on general sync storage.
export async function accessShelf(scope: string, change?: ShelfChange): Promise<ShelfResult> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const request = indexedDB.open("botcamp-private-collaboration", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("shelves");
    request.onsuccess = () => resolve(request.result);
    request.onerror = () => reject(request.error);
    request.onblocked = () => reject(new Error("本机记录暂时被占用"));
  });
  try {
    return await new Promise<ShelfResult>((resolve, reject) => {
      const tx = db.transaction("shelves", change ? "readwrite" : "readonly");
      const store = tx.objectStore("shelves");
      const get = store.get(scope);
      let result: ShelfResult;
      get.onsuccess = () => {
        const current = (get.result as PrivateShelf | undefined) ?? emptyShelf();
        const next = change ? changeShelf(current, change) : current;
        result = { shelf: next, notesChanged: current.notes !== next.notes };
        if (current !== next) store.put(next, scope);
      };
      tx.oncomplete = () => resolve(result);
      tx.onabort = () => reject(tx.error);
    });
  } finally {
    db.close();
  }
}

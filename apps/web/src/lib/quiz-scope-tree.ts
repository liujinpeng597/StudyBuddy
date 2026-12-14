export type QuizScopeNote = {
  id: string;
  title: string;
  relativePath: string;
};

export type QuizScopeFolderNode = {
  name: string;
  path: string;
  folders: QuizScopeFolderNode[];
  notes: QuizScopeNote[];
};

export type QuizScopeTree = {
  folders: QuizScopeFolderNode[];
  notes: QuizScopeNote[];
};

type MutableFolder = {
  name: string;
  path: string;
  folders: Map<string, MutableFolder>;
  notes: QuizScopeNote[];
};

export function buildQuizScopeTree(notes: QuizScopeNote[]): QuizScopeTree {
  const root = {
    name: "",
    path: "",
    folders: new Map<string, MutableFolder>(),
    notes: [] as QuizScopeNote[]
  };

  for (const note of notes) {
    const parts = note.relativePath.split("/").filter(Boolean);
    parts.pop();
    let current = root;
    for (const name of parts) {
      const folderPath = current.path ? `${current.path}/${name}` : name;
      let child = current.folders.get(name);
      if (!child) {
        child = { name, path: folderPath, folders: new Map(), notes: [] };
        current.folders.set(name, child);
      }
      current = child;
    }
    current.notes.push(note);
  }

  return {
    folders: [...root.folders.values()]
      .map(finalizeFolder)
      .sort((left, right) => left.name.localeCompare(right.name, "zh-CN")),
    notes: [...root.notes].sort((left, right) =>
      left.relativePath.localeCompare(right.relativePath, "zh-CN")
    )
  };
}

function finalizeFolder(folder: MutableFolder): QuizScopeFolderNode {
  return {
    name: folder.name,
    path: folder.path,
    folders: [...folder.folders.values()]
      .map(finalizeFolder)
      .sort((left, right) => left.name.localeCompare(right.name, "zh-CN")),
    notes: [...folder.notes].sort((left, right) =>
      left.title.localeCompare(right.title, "zh-CN")
    )
  };
}

export function filterQuizScopeTree(tree: QuizScopeTree, rawQuery: string): QuizScopeTree {
  const query = rawQuery.trim().toLocaleLowerCase("zh-CN");
  if (!query) return tree;

  const folders = tree.folders
    .map((folder) => filterFolder(folder, query, false))
    .filter((folder): folder is QuizScopeFolderNode => folder !== null);
  const notes = tree.notes.filter((note) => noteMatches(note, query));
  return { folders, notes };
}

function filterFolder(
  folder: QuizScopeFolderNode,
  query: string,
  ancestorMatched: boolean
): QuizScopeFolderNode | null {
  const selfMatched =
    ancestorMatched || folder.path.toLocaleLowerCase("zh-CN").includes(query);
  if (selfMatched) return folder;

  const folders = folder.folders
    .map((child) => filterFolder(child, query, false))
    .filter((child): child is QuizScopeFolderNode => child !== null);
  const notes = folder.notes.filter((note) => noteMatches(note, query));
  if (!folders.length && !notes.length) return null;
  return { ...folder, folders, notes };
}

function noteMatches(note: QuizScopeNote, query: string): boolean {
  return (
    note.relativePath.toLocaleLowerCase("zh-CN").includes(query) ||
    note.title.toLocaleLowerCase("zh-CN").includes(query)
  );
}

export function countFolderNotes(folder: QuizScopeFolderNode): number {
  return (
    folder.notes.length +
    folder.folders.reduce((total, child) => total + countFolderNotes(child), 0)
  );
}

export function findScopeFolder(
  tree: QuizScopeTree,
  path: string
): QuizScopeFolderNode | null {
  for (const folder of tree.folders) {
    if (folder.path === path) return folder;
    const nested = findFolder(folder, path);
    if (nested) return nested;
  }
  return null;
}

function findFolder(folder: QuizScopeFolderNode, path: string): QuizScopeFolderNode | null {
  for (const child of folder.folders) {
    if (child.path === path) return child;
    const nested = findFolder(child, path);
    if (nested) return nested;
  }
  return null;
}

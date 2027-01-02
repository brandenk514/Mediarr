import { describe, expect, it } from 'vitest';
import { FolderOwners, pictureFolders, picturesAmong, type TitleFolder } from './folders.js';

const at = (folder: string, ...files: string[]): TitleFolder => ({
  rootPath: '/m',
  folder,
  files,
});

function look(
  kind: Parameters<typeof pictureFolders>[0]['kind'],
  type: 'cover' | 'backdrop',
  own: TitleFolder[],
  others: TitleFolder[] = [],
) {
  const owners = new FolderOwners();
  for (const folder of own) owners.add('own', folder);
  for (const folder of others) owners.add('other', folder);
  return pictureFolders({ kind, id: 'own' }, type, own, owners).map(({ folder, names }) => [
    folder,
    ...names,
  ]);
}

describe('pictureFolders (#644)', () => {
  it('looks for an album in its folder, and above those of its discs', () => {
    expect(look('album', 'cover', [at('A/One')]).map(([folder]) => folder)).toEqual(['A/One']);
    expect(
      look('album', 'cover', [at('A/One/CD1'), at('A/One/CD2')]).map(([folder]) => folder),
    ).toEqual(['A/One/CD1', 'A/One', 'A/One/CD2']);
  });

  it('trusts no cover in a folder that several titles share, nor in the root folder', () => {
    expect(look('album', 'cover', [at('Singles')], [at('Singles')])).toEqual([]);
    expect(look('album', 'cover', [at('')])).toEqual([]);
  });

  it('knows a picture by the name of a movie or book wherever it is', () => {
    expect(look('movie', 'cover', [at('', 'Heat (1995).mkv')], [at('')])).toEqual([
      ['', 'heat (1995)-poster'],
    ]);
    expect(look('book', 'cover', [at('Herbert', 'Herbert/Dune.epub')], [at('Herbert')])).toEqual([
      ['Herbert', 'dune'],
    ]);
  });

  it('looks for an artist above the albums only when nobody else is in there', () => {
    const own = [at('Abba/Arrival'), at('Abba/Waterloo/CD 1')];
    expect(look('artist', 'cover', own).map(([folder]) => folder)).toEqual(['Abba']);
    expect(look('artist', 'cover', [at('Pop/Arrival')], [at('Pop/Thriller')])).toEqual([]);
  });

  it('looks for an audiobook cover in its folder, and above those of its discs', () => {
    expect(look('audiobook', 'cover', [at('A/One')]).map(([folder]) => folder)).toEqual(['A/One']);
    expect(
      look('audiobook', 'cover', [at('A/One/Disc 1'), at('A/One/Disc 2')]).map(([folder]) => folder),
    ).toEqual(['A/One/Disc 1', 'A/One', 'A/One/Disc 2']);
  });

  it('takes no cover from a folder an author does not have (#410)', () => {
    expect(look('audiobookAuthor', 'cover', [at('Terry/Pratchett')])).toEqual([]);
  });

  it('goes from the folder of a series down to its seasons', () => {
    const own = [at('Anime/Show/Season 1'), at('Anime/Show/Season 2')];
    expect(look('series', 'backdrop', own, [at('Anime/Other')]).map(([folder]) => folder)).toEqual([
      'Anime/Show',
      'Anime/Show/Season 1',
      'Anime/Show/Season 2',
    ]);
  });
});

describe('picturesAmong (#644)', () => {
  it('goes by the order of the names, in any case, and leaves out other files', () => {
    const files = ['Folder.JPG', 'cover.svg', 'cover.png', 'Cover.jpg', 'back.jpg'];
    expect(picturesAmong(files, ['cover', 'folder'])).toEqual([
      'Cover.jpg',
      'cover.png',
      'Folder.JPG',
    ]);
  });
});

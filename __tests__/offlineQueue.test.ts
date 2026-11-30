/**
 * @format
 */

import AsyncStorage from '@react-native-async-storage/async-storage';
import RNFS from 'react-native-fs';
import { ConnectError, Code } from '@connectrpc/connect';
import {
  OFFLINE_QUEUE_KEY,
  clearQueue,
  createNoteOrQueue,
  flushPendingNotes,
  getPendingNotes,
  requestFlush,
  setFlushHandler,
  refreshPendingCount,
  useQueuedNoteTotal,
} from '../src/api/offlineQueue';
import { act, renderHook } from '@testing-library/react-native';
import { persister } from '../src/api/queryClient';
import { createNote } from '../src/api/notes';

jest.mock('../src/api/notes', () => ({
  createNote: jest.fn(),
}));
jest.mock('../src/utils/logger');

const mockedCreateNote = jest.mocked(createNote);

beforeEach(async () => {
  mockedCreateNote.mockReset();
  await clearQueue();
});

describe('createNoteOrQueue', () => {
  it('sends directly when online', async () => {
    mockedCreateNote.mockResolvedValue({ id: 'n1' } as never);
    const result = await createNoteOrQueue('alice', 'tok', 'hello', ['a']);
    expect(result.status).toBe('sent');
    expect(await getPendingNotes()).toEqual([]);
  });

  it.each([
    ['Unavailable', new ConnectError('down', Code.Unavailable)],
    ['DeadlineExceeded', new ConnectError('slow', Code.DeadlineExceeded)],
    ['network failure', new TypeError('Network request failed')],
  ])('queues on %s', async (_name, error) => {
    mockedCreateNote.mockRejectedValue(error);
    const result = await createNoteOrQueue('alice', 'tok', 'hello', ['a']);
    expect(result).toEqual({ status: 'queued' });
    const queue = await getPendingNotes();
    expect(queue).toHaveLength(1);
    expect(queue[0]).toMatchObject({
      userId: 'alice',
      content: 'hello',
      tags: ['a'],
    });
  });

  it.each([
    ['Unauthenticated', Code.Unauthenticated],
    ['PermissionDenied', Code.PermissionDenied],
    ['InvalidArgument', Code.InvalidArgument],
  ])('surfaces %s without queueing', async (_name, code) => {
    const error = new ConnectError('nope', code);
    mockedCreateNote.mockRejectedValue(error);
    await expect(createNoteOrQueue('alice', 'tok', 'hello')).rejects.toBe(error);
    expect(await getPendingNotes()).toEqual([]);
  });

  it('keeps order by queueing behind notes that cannot be replayed yet', async () => {
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await createNoteOrQueue('alice', 'tok', 'first');
    mockedCreateNote.mockResolvedValue({ id: 'n2' } as never);
    mockedCreateNote.mockRejectedValueOnce(new ConnectError('down', Code.Unavailable));
    const result = await createNoteOrQueue('alice', 'tok', 'second');
    expect(result.status).toBe('queued');
    expect((await getPendingNotes()).map(n => n.content)).toEqual([
      'first',
      'second',
    ]);
  });
});

describe('flushPendingNotes', () => {
  it('replays queued notes in order and empties the queue', async () => {
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await createNoteOrQueue('alice', 'tok', 'one');
    await createNoteOrQueue('alice', 'tok', 'two');
    await createNoteOrQueue('alice', 'tok', 'three');

    mockedCreateNote.mockReset();
    mockedCreateNote.mockResolvedValue({ id: 'ok' } as never);
    const result = await flushPendingNotes('alice', 'tok');

    expect(result).toEqual({ sent: 3, remaining: 0 });
    expect(mockedCreateNote.mock.calls.map(c => c[2])).toEqual([
      'one',
      'two',
      'three',
    ]);
    expect(await getPendingNotes()).toEqual([]);
  });

  it('stops at the first transient failure and keeps the rest', async () => {
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await createNoteOrQueue('alice', 'tok', 'one');
    await createNoteOrQueue('alice', 'tok', 'two');

    mockedCreateNote.mockReset();
    mockedCreateNote
      .mockResolvedValueOnce({ id: 'ok' } as never)
      .mockRejectedValueOnce(new ConnectError('down', Code.Unavailable));
    const result = await flushPendingNotes('alice', 'tok');

    expect(result.sent).toBe(1);
    expect(result.remaining).toBe(1);
    expect((await getPendingNotes()).map(n => n.content)).toEqual(['two']);
  });

  it('only replays notes for the given user', async () => {
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await createNoteOrQueue('alice', 'tok', 'mine');
    await createNoteOrQueue('bob', 'tok2', 'theirs');

    mockedCreateNote.mockReset();
    mockedCreateNote.mockResolvedValue({ id: 'ok' } as never);
    await flushPendingNotes('alice', 'tok');

    expect(mockedCreateNote).toHaveBeenCalledTimes(1);
    expect((await getPendingNotes()).map(n => n.userId)).toEqual(['bob']);
  });
});

describe('logout cleanup', () => {
  it('clearQueue removes all queued notes from storage', async () => {
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await createNoteOrQueue('alice', 'tok', 'one');
    expect(await AsyncStorage.getItem(OFFLINE_QUEUE_KEY)).not.toBeNull();
    await clearQueue();
    expect(await AsyncStorage.getItem(OFFLINE_QUEUE_KEY)).toBeNull();
  });

  it('removes the persisted query cache', async () => {
    await persister.persistClient({
      timestamp: Date.now(),
      buster: '',
      clientState: { mutations: [], queries: [] },
    });
    await new Promise(resolve => setTimeout(resolve, 150));
    await persister.removeClient();
    expect(await persister.restoreClient()).toBeUndefined();
  });
});

describe('requestFlush', () => {
  it('invokes the registered handler', () => {
    const handler = jest.fn();
    setFlushHandler(handler);
    requestFlush();
    setFlushHandler(null);
    requestFlush();
    expect(handler).toHaveBeenCalledTimes(1);
  });
});

describe('attachments', () => {
  it('replays a note with the time it was written', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1795000000000);
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await createNoteOrQueue('alice', 'tok', 'offline');

    now.mockReturnValue(1795000000000 + 26 * 60 * 60 * 1000);
    mockedCreateNote.mockReset();
    mockedCreateNote.mockResolvedValue({ id: 'ok' } as never);
    await flushPendingNotes('alice', 'tok');
    now.mockRestore();

    expect(mockedCreateNote.mock.calls[0][6]).toBe(1795000000000);
  });

  it('dates a queued note from when it was submitted, not when the request failed', async () => {
    const now = jest.spyOn(Date, 'now').mockReturnValue(1795000000000);
    mockedCreateNote.mockImplementation(() => {
      now.mockReturnValue(1795000090000);
      return Promise.reject(new ConnectError('down', Code.Unavailable));
    });
    await createNoteOrQueue('alice', 'tok', 'late');
    now.mockRestore();

    expect((await getPendingNotes())[0].createdAt).toBe(1795000000000);
  });

  const photo = { data: 'aGVsbG8=', mimeType: 'image/png' };

  it('keeps attachment bytes out of storage and replays them', async () => {
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await createNoteOrQueue('alice', 'tok', 'pic', [], [photo]);
    expect(await AsyncStorage.getItem(OFFLINE_QUEUE_KEY)).not.toContain(photo.data);

    mockedCreateNote.mockReset();
    mockedCreateNote.mockResolvedValue({ id: 'ok' } as never);
    await flushPendingNotes('alice', 'tok');
    expect(mockedCreateNote).toHaveBeenCalledWith('alice', 'tok', 'pic', [], [photo], undefined, expect.any(Number));
  });

  it('does not queue an upload that timed out', async () => {
    const error = new ConnectError('slow', Code.DeadlineExceeded);
    mockedCreateNote.mockRejectedValue(error);
    await expect(createNoteOrQueue('alice', 'tok', 'pic', [], [photo])).rejects.toBe(error);
    expect(await getPendingNotes()).toEqual([]);
  });
});

describe('stuck notes', () => {
  it('keeps a refused note without blocking the notes behind it', async () => {
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await createNoteOrQueue('alice', 'tok', 'refused');
    await createNoteOrQueue('alice', 'tok', 'fine');

    mockedCreateNote.mockReset();
    mockedCreateNote
      .mockRejectedValueOnce(new ConnectError('subscription required', Code.PermissionDenied))
      .mockResolvedValue({ id: 'ok' } as never);
    expect(await flushPendingNotes('alice', 'tok')).toEqual({ sent: 1, remaining: 1 });
    expect((await getPendingNotes()).map(n => n.content)).toEqual(['refused']);

    mockedCreateNote.mockRejectedValueOnce(new ConnectError('subscription required', Code.PermissionDenied));
    const result = await createNoteOrQueue('alice', 'tok', 'new');
    expect(result.status).toBe('sent');
  });

  it('still sends new notes when stored queue cannot be read', async () => {
    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('Row too big to fit into CursorWindow'));
    mockedCreateNote.mockResolvedValue({ id: 'n1' } as never);
    expect((await createNoteOrQueue('alice', 'tok', 'hello')).status).toBe('sent');
  });
});

describe('storage failures', () => {
  const photo = { data: 'aGVsbG8=', mimeType: 'image/png' };

  it('does not overwrite stored notes it could not read', async () => {
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await createNoteOrQueue('alice', 'tok', 'kept');
    const stored = await AsyncStorage.getItem(OFFLINE_QUEUE_KEY);

    jest.spyOn(AsyncStorage, 'getItem')
      .mockRejectedValueOnce(new Error('Row too big to fit into CursorWindow'))
      .mockRejectedValueOnce(new Error('Row too big to fit into CursorWindow'));
    await expect(createNoteOrQueue('alice', 'tok', 'new')).rejects.toThrow('CursorWindow');
    expect(await AsyncStorage.getItem(OFFLINE_QUEUE_KEY)).toBe(stored);
  });

  it('deletes attachment files when queueing fails', async () => {
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    jest.spyOn(AsyncStorage, 'setItem').mockRejectedValueOnce(new Error('disk full'));
    await expect(createNoteOrQueue('alice', 'tok', 'pic', [], [photo])).rejects.toThrow('disk full');
    expect(RNFS.unlink).toHaveBeenCalledWith(expect.stringMatching(/\/offline-notes\/.+-image-0$/));
  });
});

describe('useQueuedNoteTotal', () => {
  it('counts every user and reports an unreadable queue as null', async () => {
    mockedCreateNote.mockRejectedValue(new ConnectError('down', Code.Unavailable));
    await createNoteOrQueue('alice', 'tok', 'one');
    await createNoteOrQueue('bob', 'tok2', 'two');
    const { result } = await renderHook(() => useQueuedNoteTotal());
    expect(result.current).toBe(2);

    jest.spyOn(AsyncStorage, 'getItem').mockRejectedValueOnce(new Error('Row too big'));
    await act(async () => {
      await expect(refreshPendingCount()).rejects.toThrow('Row too big');
    });
    expect(result.current).toBeNull();
  });
});

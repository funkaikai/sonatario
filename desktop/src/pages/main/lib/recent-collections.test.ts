import { describe, expect, it } from 'vitest'
import type { CollectionMembership } from '~/lib/media-collection'
import type { TranscriptEntry } from '~/lib/transcripts-store'
import type { Job } from '../hooks/transcribe-queue-types'
import { availableRecentGroups, effectiveRecentGroup, recentCollectionRows } from './recent-collections'

const collection: CollectionMembership = { platform: 'bilibili', id: 'season:1:2', title: '课程', url: 'https://space.bilibili.com/1/lists/2?type=season', index: 1 }
const record = (path: string, index: number, extra = {}): TranscriptEntry => ({ path, name: `视频${index}`, createdAt: new Date(index * 1000), collection: { ...collection, index }, ...extra })
const job = (extra = {}): Job => ({ id: 'live', name: '视频3', path: '/audio.m4a', status: 'running', segments: [], progress: 5,
	collection: { ...collection, index: 3 }, createdAt: new Date(5000).toISOString(), ...extra })
const group = { id: 'collection:bilibili:season:1:2', title: '课程' }
describe('recent collection grouping', () => {
	it('merges imports by stable identity, sorts by playlist order, and keeps independent records', () => {
		const rows = recentCollectionRows([record('/second', 2), record('/first', 1), record('/plain', 0, { collection: undefined })], [job()], '', new Set())
		expect(rows.map((row) => row.key)).toEqual(['collection:bilibili:season:1:2', '/first', '/second', 'job:live', '/plain'])
		expect(rows[0]).toMatchObject({ kind: 'collection', pending: 1, completed: 2 })
	})
	it('keeps identically named collections separate', () => {
		const rows = recentCollectionRows([record('/a', 1), record('/b', 2, { collection: { ...collection, id: 'season:1:9' } })], [], '', new Set())
		expect(rows.filter((row) => row.kind === 'collection')).toHaveLength(2)
	})
	it('avoids showing the saved record twice while its job remains active', () => {
		const rows = recentCollectionRows([record('/same', 1)], [job({ savedPath: '/same' })], '', new Set())
		expect(rows).toHaveLength(2)
		expect(rows[1].kind).toBe('job')
	})
	it('searches group names and titles, expanding results even when the group is collapsed', () => {
		const collapsed = new Set(['collection:bilibili:season:1:2'])
		expect(recentCollectionRows([record('/a', 1)], [], '', collapsed)).toHaveLength(1)
		expect(recentCollectionRows([record('/a', 1)], [], '课程', collapsed)).toHaveLength(2)
		expect(recentCollectionRows([record('/a', 1), record('/b', 2)], [], '视频2', collapsed).map((row) => row.key)).toEqual(['collection:bilibili:season:1:2', '/b'])
	})
	it('appends manual members after original playlist entries without changing their media provenance', () => {
		const fromAnotherCollection = record('/moved', 1, { collection: { ...collection, id: 'season:4:5' }, grouping: { group, order: 200 } })
		const independent = record('/plain', 0, { collection: undefined, grouping: { group, order: 100 } })
		const rows = recentCollectionRows([fromAnotherCollection, independent, record('/second', 2), record('/first', 1)], [], '', new Set())
		expect(rows.map((row) => row.key)).toEqual([group.id, '/first', '/second', '/plain', '/moved'])
		expect(rows[0]).toMatchObject({ group, completed: 4, members: expect.any(Array) })
		expect(rows.find((row) => row.key === '/plain')).toMatchObject({ group })
		expect(fromAnotherCollection.collection?.id).toBe('season:4:5')
		expect(rows.filter((row) => row.kind === 'collection')).toHaveLength(1)
	})
	it('removes a collected record from its displayed group using an explicit no-group override', () => {
		const entry = record('/removed', 2, { grouping: { group: null, order: 1 } })
		expect(effectiveRecentGroup(entry)).toBeUndefined()
		const rows = recentCollectionRows([entry], [], '', new Set())
		expect(rows.map((row) => row.key)).toEqual(['/removed'])
		expect(rows[0]).not.toHaveProperty('group', expect.anything())
		expect(availableRecentGroups([entry], [])).toEqual([])
		expect(entry.collection).toEqual({ ...collection, index: 2 })
	})
	it('uses the saved row assignment for its active job and keeps the job’s status', () => {
		const destination = { id: 'collection:bilibili:parts:BV1234567890', title: '另一个合集' }
		const saved = record('/same', 1, { grouping: { group: destination, order: 50 } })
		const active = job({ savedPath: '/same' })
		const rows = recentCollectionRows([saved], [active], '', new Set())
		expect(rows.map((row) => row.key)).toEqual([destination.id, 'job:live'])
		expect(rows[0]).toMatchObject({ group: destination, pending: 1 })
		expect(rows[1]).toMatchObject({ kind: 'job', job: active, group: destination })
		expect(active.collection?.id).toBe(collection.id)
		expect(availableRecentGroups([saved], [active])).toEqual([destination])
	})
	it('does not resurrect a removed group when its record is represented by a running job', () => {
		const saved = record('/same', 1, { grouping: { group: null, order: 3 } })
		const rows = recentCollectionRows([saved], [job({ savedPath: '/same' })], '', new Set())
		expect(rows.map((row) => row.key)).toEqual(['job:live'])
		expect(rows[0]).toMatchObject({ group: undefined })
		expect(availableRecentGroups([saved], [job({ savedPath: '/same' })])).toEqual([])
	})
	it('retains live collection grouping when the saved row has no collection sidecar yet', () => {
		const saved = record('/same', 0, { collection: undefined })
		expect(recentCollectionRows([saved], [job({ savedPath: '/same' })], '', new Set())[0]).toMatchObject({ group })
	})
	it('searches the destination name and does not match the old collection name after a move', () => {
		const entry = record('/moved', 1, { grouping: { group: { ...group, id: 'collection:bilibili:season:2:3', title: '访谈' }, order: 9 } })
		const collapsed = new Set(['collection:bilibili:season:2:3'])
		expect(recentCollectionRows([entry], [], '访谈', collapsed).map((row) => row.key)).toEqual(['collection:bilibili:season:2:3', '/moved'])
		expect(recentCollectionRows([entry], [], '课程', collapsed)).toEqual([])
	})
	it('lists nonempty destinations once by identity and most recently updated first', () => {
		const first = record('/a', 1)
		const second = record('/b', 2, { collection: { ...collection, id: 'season:1:9' } })
		const moved = record('/c', 3, { collection: undefined, grouping: { group, order: 100 } })
		const groups = availableRecentGroups([first, second, moved], [])
		expect(groups).toEqual([group, { id: 'collection:bilibili:season:1:9', title: '课程' }])
		expect(groups).toHaveLength(2)
		expect(availableRecentGroups([first, second, moved], [])).toEqual(groups)
	})
})

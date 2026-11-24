import { describe, expect, test } from 'bun:test'
import { conversationHref, conversationHrefFor } from './ConversationListItemHost'

describe('conversationHref', () => {
	test('builds the messages detail route for a pubkey', () => {
		expect(conversationHref('abc')).toBe('/messages/abc')
	})
})

describe('conversationHrefFor', () => {
	test('defaults to the browse messages prefix', () => {
		expect(conversationHrefFor('abc')).toBe('/messages/abc')
	})

	test('uses the seller console prefix when given one', () => {
		expect(conversationHrefFor('abc', '/dashboard/home/messages')).toBe('/dashboard/home/messages/abc')
	})
})

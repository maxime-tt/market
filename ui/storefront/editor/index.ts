/**
 * Presentational pieces of the page editor's own chrome (ADR-0055 onward):
 * drawer cards, hints, the status pill and plain-words fields. Pure props; the
 * platform builder wires them into Puck.
 */
export { BlockCard, WhatsThis } from './BlockCard'
export { BlockThumbnail } from './BlockThumbnail'
export { STOREFRONT_BLOCK_GROUPS, STOREFRONT_BLOCK_GUIDE, storefrontBlockGuide, type StorefrontBlockGuide } from './blockGuide'
export { PublishControls } from './PublishControls'
export {
	storefrontPublishState,
	storefrontPublishedMessage,
	type StorefrontPublishState,
	type StorefrontPublishTone,
} from './publishStatus'
export {
	AccentTitleField,
	FormattedTextField,
	HERO_HEIGHTS,
	LinkPickerField,
	SizeChoiceField,
	SwitchField,
	applyFormat,
	buildLink,
	describeLink,
	formatAccentTitle,
	parseAccentTitle,
	type LinkKind,
	type LinkPageOption,
} from './PlainFields'
export { GoLiveCelebration, defaultGoLiveNote, shouldCelebrateGoLive } from './GoLiveCelebration'
export { STOREFRONT_READY_SECTIONS, insertReadySection, readySection, type ReadySection, type ReadySectionBlock } from './readySections'
export { ReadySectionsPanel } from './ReadySectionsPanel'
export { BuyerViewBar, type BuyerViewport } from './BuyerViewBar'
export {
	PRODUCT_BLOCK_TYPES,
	gettingStartedSteps,
	hasBannerPicture,
	type GettingStartedInput,
	type GettingStartedStep,
	type GettingStartedStepId,
} from './gettingStarted'
export { GettingStartedChecklist, ProgressRing } from './GettingStartedChecklist'

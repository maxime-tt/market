import { ImageUploader } from '@platform/web/media/ImageUploader'
import { FieldLabel } from '@puckeditor/core'
import { ImageIcon } from 'lucide-react'

/**
 * Image picker for page blocks: drop or choose a file and it goes to the
 * instance's Blossom server, or paste a link as before. The block still stores
 * a plain URL, so published pages are unchanged.
 */
export function ImageUrlField({
	label,
	value,
	onChange,
	readOnly,
	dimensionText,
}: {
	label: string
	value: string | undefined
	onChange: (url: string) => void
	readOnly?: boolean
	dimensionText?: string
}) {
	// Custom fields draw their own label; FieldLabel matches Puck's built-in ones.
	return (
		<FieldLabel label={label} icon={<ImageIcon className="size-4" />} readOnly={readOnly} el="div">
			{readOnly ? (
				<p className="break-all text-xs text-muted-foreground">{value || 'No image'}</p>
			) : (
				<div data-testid="storefront-image-field">
					<ImageUploader
						compact
						src={null}
						index={0}
						imagesLength={1}
						initialUrl={value ?? ''}
						imageDimensionText={dimensionText}
						onSave={({ url }) => onChange(url)}
						onDelete={() => onChange('')}
						onUrlChange={onChange}
					/>
				</div>
			)}
		</FieldLabel>
	)
}

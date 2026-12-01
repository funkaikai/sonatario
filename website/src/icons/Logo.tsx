import { cn } from '~/lib/style'

export default function Logo({ className }: { className?: string }) {
	return (
		<img
			src={`${import.meta.env.BASE_URL}sonatario-icon.png`}
			className={cn('size-8 shrink-0', className)}
			alt=""
			aria-hidden="true"
			width="1024"
			height="1024"
		/>
	)
}

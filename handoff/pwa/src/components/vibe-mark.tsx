import { cn } from '~/lib/style'

/** Shared Sonatario application icon; its URL follows the deployed PWA base. */
export function VibeMark({ className }: { className?: string }) {
	return (
		<img src={`${import.meta.env.BASE_URL}logo.svg?brand=black-b`} alt="Sonatario" width={24} height={24} className={cn('shrink-0', className)} />
	)
}

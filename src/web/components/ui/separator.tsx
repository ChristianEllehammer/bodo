import * as React from "react"
import { Separator as SeparatorPrimitive } from "@ui-sdk/react/separator"
import { cn } from "cn"

function Separator({
  className,
  ...props
}: Omit<React.ComponentProps<typeof SeparatorPrimitive>, "className"> & {
  className?: string
}) {
  return (
    <SeparatorPrimitive
      className={cn(
        "shrink-0 bg-border data-horizontal:h-px data-horizontal:w-full data-horizontal:origin-top data-horizontal:scale-y-(--hairline-scale) data-vertical:w-px data-vertical:self-stretch data-vertical:origin-left data-vertical:scale-x-(--hairline-scale)",
        className
      )}
      {...props}
    />
  )
}

export { Separator }

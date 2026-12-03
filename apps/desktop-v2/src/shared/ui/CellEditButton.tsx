import type { ReactNode } from "react";
import { cn, IconButton } from "@proxyshard/shardx-ui-kit";
import { rowActionIcons } from "./rowActionIcons";
import { rowButtonHoverClass } from "./RowHoverActions";
import { rowTint, type RowTone } from "./rowFill";

export type CellSecondaryAction = {
  icon: ReactNode;
  label: string;
  onClick: () => void;
};

/// An editable list cell's hover action strip (owner feature 2026-09-26).
/// Supports an optional `secondary` action (such as copying the full proxy URL)
/// right before the edit button while keeping zero layout width at rest.
export function CellEditButton({
  label,
  onEdit,
  secondary,
  tabIndex,
  lead = false,
  tone = "none",
  decorated = true,
}: {
  /** "Edit tags for Etsy craft shop", or "Add …" for an empty cell. */
  label?: string;
  onEdit?: () => void;
  secondary?: CellSecondaryAction;
  /** 0 on the active row only (the rows' roving tab order). */
  tabIndex: number;
  lead?: boolean;
  tone?: RowTone;
  decorated?: boolean;
}) {
  const Icon = rowActionIcons.editField;
  const tint = rowTint(tone);
  const hasEdit = Boolean(onEdit && label);
  const count = (secondary ? 1 : 0) + (hasEdit ? 1 : 0);
  if (count === 0) return null;

  const stopDouble = (e: React.MouseEvent) => e.stopPropagation();
  const handleEdit = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.detail > 1) return;
    onEdit?.();
  };
  const handleSecondary = (e: React.MouseEvent) => {
    e.stopPropagation();
    if (e.detail > 1) return;
    secondary?.onClick();
  };

  if (lead) {
    return (
      <span className="inline-flex shrink-0 items-center gap-[2px]">
        {secondary && (
          <IconButton
            variant="neutral"
            mode="ghost"
            size="3xsmall"
            tabIndex={tabIndex}
            className={cn("shrink-0 pointer-events-auto", rowButtonHoverClass)}
            icon={secondary.icon}
            label={secondary.label}
            onClick={handleSecondary}
            onDoubleClick={stopDouble}
          />
        )}
        {hasEdit && label && (
          <IconButton
            variant="neutral"
            mode="ghost"
            size="3xsmall"
            tabIndex={tabIndex}
            className={cn("shrink-0 pointer-events-auto", rowButtonHoverClass)}
            icon={<Icon className="size-3.5" />}
            label={label}
            onClick={handleEdit}
            onDoubleClick={stopDouble}
          />
        )}
      </span>
    );
  }

  return (
    <span
      className={cn(
        "pointer-events-none absolute inset-y-0 flex w-0 shrink-0 items-center overflow-hidden",
        count === 2
          ? "left-[min(100%,calc(100cqw_-_64px))] group-hover/cell:w-[64px] focus-within:w-[64px]"
          : "left-[min(100%,calc(100cqw_-_38px))] group-hover/cell:w-[38px] focus-within:w-[38px]",
        "group-hover/cell:overflow-visible group-hover/cell:pointer-events-auto",
        "focus-within:overflow-visible focus-within:pointer-events-auto",
      )}
    >
      {decorated && (
        <span aria-hidden className="relative h-full w-[14px] shrink-0">
          <span className={cn("absolute inset-0 bg-gradient-to-r from-transparent", tint.fadeTo)} />
          <span className={cn("absolute inset-0 bg-gradient-to-r from-transparent", tint.fades[0])} />
          <span className={cn("absolute inset-0 bg-gradient-to-r from-transparent", tint.fades[1])} />
        </span>
      )}
      <span className="relative flex h-full items-center gap-[2px]">
        {decorated && <span aria-hidden className={cn("absolute inset-0", tint.base)} />}
        {decorated && <span aria-hidden className={cn("absolute inset-0", tint.fill)} />}
        {secondary && (
          <IconButton
            variant="neutral"
            mode="ghost"
            size="3xsmall"
            tabIndex={tabIndex}
            className={cn("relative shrink-0", rowButtonHoverClass)}
            icon={secondary.icon}
            label={secondary.label}
            onClick={handleSecondary}
            onDoubleClick={stopDouble}
          />
        )}
        {hasEdit && label && (
          <IconButton
            variant="neutral"
            mode="ghost"
            size="3xsmall"
            tabIndex={tabIndex}
            className={cn("relative shrink-0", rowButtonHoverClass)}
            icon={<Icon className="size-3.5" />}
            label={label}
            onClick={handleEdit}
            onDoubleClick={stopDouble}
          />
        )}
      </span>
    </span>
  );
}

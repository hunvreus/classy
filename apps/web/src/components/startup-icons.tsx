import {
  UnfoldMoreIcon,
  CircleCheckIcon,
  CloudServerIcon,
  MoreHorizontalIcon,
  FileTextIcon,
  FolderAddIcon,
  InformationSquareIcon,
  ComputerIcon,
  LoaderCircleIcon,
  MinusIcon,
  OctagonXIcon,
  PanelLeftIcon,
  PanelRightIcon,
  PencilEdit02Icon,
  Search01Icon,
  Alert02Icon,
} from "@hugeicons/core-free-icons";
import { HugeiconsIcon, type HugeiconsProps, type IconSvgElement } from "@hugeicons/react";

export function icon(glyph: IconSvgElement, symbol: string, strokeWidth = 1.75) {
  function Icon(props: Omit<HugeiconsProps, "icon">) {
    return <HugeiconsIcon aria-hidden="true" data-symbol={symbol} icon={glyph} strokeWidth={strokeWidth} {...props} />;
  }
  return Object.assign(Icon, { glyph, symbol, strokeWidth });
}

export type IconComponent = ReturnType<typeof icon>;

export const ChevronsUpDown = /* @__PURE__ */ icon(UnfoldMoreIcon, "unfold-more", 2);
export const CircleCheck = /* @__PURE__ */ icon(CircleCheckIcon, "circle-check");
export const CloudServer = /* @__PURE__ */ icon(CloudServerIcon, "cloud-server");
export const Ellipsis = /* @__PURE__ */ icon(MoreHorizontalIcon, "more-horizontal");
export const FileText = /* @__PURE__ */ icon(FileTextIcon, "file-text");
export const FolderPlus = /* @__PURE__ */ icon(FolderAddIcon, "folder-add");
export const Info = /* @__PURE__ */ icon(InformationSquareIcon, "information-square");
export const Computer = /* @__PURE__ */ icon(ComputerIcon, "computer");
export const Loader2 = /* @__PURE__ */ icon(LoaderCircleIcon, "loader-circle");
export const Minus = /* @__PURE__ */ icon(MinusIcon, "minus", 2);
export const OctagonX = /* @__PURE__ */ icon(OctagonXIcon, "octagon-x");
export const PanelLeft = /* @__PURE__ */ icon(PanelLeftIcon, "panel-left");
export const PanelRight = /* @__PURE__ */ icon(PanelRightIcon, "panel-right");
export const PencilEdit = /* @__PURE__ */ icon(PencilEdit02Icon, "pencil-edit-02");
export const Search = /* @__PURE__ */ icon(Search01Icon, "search-01");
export const TriangleAlert = /* @__PURE__ */ icon(Alert02Icon, "alert-02");

// @evoloop/ui: the workbench design system. Components here know nothing about evoLoop business objects;
// mapping Task, Run or Delivery states onto these props happens in the workbench's shared layer.
export { cn } from "./lib/cn";
export { Button, IconButton, buttonVariants, type ButtonProps, type IconButtonProps } from "./components/button";
export { plainPrimaryButton } from "./lib/plainButton";
export { fieldControl } from "./lib/plainField";
export { Field, Input, Select, Textarea, type FieldProps, type SelectProps } from "./components/field";
export { Checkbox, RadioGroup, RadioGroupItem, type CheckboxProps, type RadioGroupProps, type RadioGroupItemProps } from "./components/choice";
export { StatusTag, Badge, CountDot, Notice, type StatusTone, type StatusTagProps, type NoticeTone, type NoticeProps } from "./components/status";
export { EmptyState, LoadingState, RefreshingIndicator, ErrorState, UnknownState, type EmptyStateProps, type LoadingStateProps, type ErrorStateProps, type UnknownStateProps } from "./components/states";
export { ListRow, CollapsibleRow, type ListRowProps, type CollapsibleRowProps } from "./components/list";
export {
  Tabs, TabsList, TabsTrigger, TabsContent,
  TooltipProvider, Tooltip, TooltipTrigger, TooltipContent,
  DropdownMenu, DropdownMenuTrigger, DropdownMenuContent, DropdownMenuItem, DropdownMenuGroup, DropdownMenuLabel, DropdownMenuSeparator, DropdownMenuSegmented, DropdownMenuSegment,
  HoverCard, HoverCardTrigger, HoverCardContent,
  Dialog, DialogTrigger, DialogClose, DialogContent, DialogTitle, DialogDescription, DialogFooter, ConfirmDialog, type ConfirmDialogProps,
  Sheet, SheetTrigger, SheetClose, SheetContent, SheetTitle, SheetDescription,
} from "./components/overlays";
export {
  AgentAvatar, AgentMark, AvatarPlaceholder, IdentityAvatar, PersonAvatar, agentMarkColors,
  type AgentAvatarProps, type AgentMarkColor, type AgentMarkProps, type AgentPresence, type AvatarPlaceholderProps, type AvatarShape, type IdentityAvatarProps,
  type IdentityMarkName, type PersonAvatarProps,
} from "./components/avatar";
// The graphic components of the visual language (DEC-058): identity, state, quantity, progress and time each in their own form.
export { roleTones, roleToneAt, roleToneFor, toneColor, type Ground, type RoleTone, type StateTone, type Tone } from "./lib/tone";
export { Icon, iconNames, type IconName, type IconProps } from "./components/icon";
export { Chip, IconTile, StatusDot, type ChipProps, type IconTileProps, type StatusDotProps } from "./components/chip";
export { Segmented, SegmentedItem, cardSurface, railGroupTitle, segmentedTrack, segmentClass, segmentChosenClass, type SegmentedProps, type SegmentedItemProps } from "./components/surface";
export {
  Ring, Meter, DayBars, StackedBar, UnitGrid,
  type RingProps, type MeterProps, type DayBarsProps, type StackedBarProps, type StackedSegment, type UnitGridProps, type LitTone,
} from "./components/figures";
export { Steps, TimeAxis, Timeline, Waypoints, type Step, type StepsProps, type TimeAxisProps, type TimeMark, type TimelineItem, type TimelineProps, type Waypoint, type WaypointsProps } from "./components/progress";
export { Logo, type LogoProps } from "./components/logo";
export {
  Mention, MessageBubble, AgentMessage, ToolSummary, toolStepVisual, NestedActivity, LiveStatusLine, QuestionCard, TodoList, QueuedMessages, TurnSummary,
  type MessageBubbleProps, type ToolStep, type ToolStepState, type ToolSummaryProps, type NestedActivityProps, type LiveStatusLineProps, type QuestionOption,
  type QuestionCardProps, type TodoItem, type TodoStatus, type QueuedMessage, type QueuedMessagesProps, type TurnSummaryProps,
} from "./components/conversation";
export {
  Composer, composerMenu, matchQuery, type ComposerSendMode,
  type ComposerProps, type ComposerCommand, type ComposerAgent, type ComposerAttachment, type ComposerMenu,
} from "./components/composer";

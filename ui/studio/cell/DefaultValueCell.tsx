import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "../../components/ui/tooltip";

export interface DefaultValueCellProps {
  defaultValue: string;
}

/** Longest default expression shown inside the cell. */
const MAX_CELL_EXPRESSION_LENGTH = 80;
/** Longest default expression shown in the tooltip. */
const MAX_TOOLTIP_EXPRESSION_LENGTH = 1_000;

/**
 * An untouched insert-row cell whose column has a database default. Studio
 * leaves the column out of the INSERT, so the database fills it in.
 */
export function DefaultValueCell(props: DefaultValueCellProps) {
  const expression = formatDefaultExpression(props.defaultValue);

  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="block min-w-0 truncate select-none text-muted-foreground">
            <span className="italic">(default)</span>{" "}
            <code className="font-mono text-xs">
              {truncate(expression, MAX_CELL_EXPRESSION_LENGTH)}
            </code>
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-sm text-xs">
          <p>The database fills this in when the row is saved:</p>
          <code className="break-all font-mono">
            {truncate(
              getExactDefaultExpression(props.defaultValue),
              MAX_TOOLTIP_EXPRESSION_LENGTH,
            )}
          </code>
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * An untouched insert-row cell whose column is NOT NULL and has no database
 * default. Studio sends nothing for it, so saving fails unless a value is
 * entered. Defaults that live only in Prisma Client (`@default(ulid())`,
 * `@default(cuid())`, `@updatedAt`, ...) are invisible to the database and
 * land here too.
 */
export function RequiredValueCell() {
  return (
    <TooltipProvider delayDuration={120}>
      <Tooltip>
        <TooltipTrigger asChild>
          <span className="italic select-none text-muted-foreground">
            (required)
          </span>
        </TooltipTrigger>
        <TooltipContent side="bottom" className="max-w-sm text-xs">
          This column has no database default. Enter a value before saving.
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

/**
 * Shows a Postgres literal default such as `'User'::user_role` as `'User'`,
 * and an empty default as `''`. Every other expression is shown as the
 * database reports it.
 */
export function formatDefaultExpression(defaultValue: string): string {
  // MySQL reports a literal `DEFAULT ''` as an empty string.
  if (defaultValue === "") {
    return "''";
  }

  const literalWithCast = /^('(?:[^']|'')*')::[\w ."[\]]+$/.exec(defaultValue);

  return literalWithCast ? literalWithCast[1]! : defaultValue;
}

/**
 * The default exactly as the database reports it, for the tooltip, so an
 * engineer can see the full expression (cast included) in one hover. Only an
 * empty default is shown as `''`, so it isn't blank.
 */
export function getExactDefaultExpression(defaultValue: string): string {
  return defaultValue === "" ? "''" : defaultValue;
}

function truncate(text: string, maxLength: number): string {
  return text.length > maxLength ? `${text.slice(0, maxLength - 1)}…` : text;
}

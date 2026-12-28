const SHAPE =
  "col-start-1 row-start-1 w-full min-w-0 rounded-md border px-1.5 py-0.5 font-serif text-[20px] font-semibold leading-snug break-words";

/** A name field that grows onto more lines, so a long name is never cut off. */
export function WrappingNameInput({
  value,
  placeholder,
  onChange,
}: {
  value: string;
  placeholder: string;
  onChange: (value: string) => void;
}) {
  return (
    <div className="-mx-1.5 grid">
      <span aria-hidden className={`${SHAPE} invisible whitespace-pre-wrap border-transparent`}>
        {value || placeholder}{" "}
      </span>
      <textarea
        aria-label="Name"
        rows={1}
        value={value}
        placeholder={placeholder}
        onChange={(e) => onChange(e.target.value.replace(/[\r\n]+/g, " "))}
        onKeyDown={(e) => {
          if (e.key === "Enter") e.preventDefault();
        }}
        className={`${SHAPE} resize-none overflow-hidden border-transparent bg-transparent text-ink outline-none hover:border-border focus:border-primary`}
      />
    </div>
  );
}

import { Fragment } from 'react';

const LINK = /(https?:\/\/[^\s)]+|\bmods\.factorio\.com\b[^\s)]*)/;

/**
 * Text with its web addresses as links, such as a template's description. A click on a
 * link opens it in a new tab and doesn't also open the card it sits on.
 */
export function LinkedText({ text }: { text: string }) {
  return (
    <>
      {text.split(LINK).map((part, i) => {
        if (i % 2 === 0) return <Fragment key={i}>{part}</Fragment>;
        // A sentence's full stop isn't part of the address.
        const [, address, after] = /^(.*?)([.,;:]*)$/.exec(part)!;
        return (
          <Fragment key={i}>
            <a href={address.startsWith('http') ? address : `https://${address}`} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>
              {address}
            </a>
            {after}
          </Fragment>
        );
      })}
    </>
  );
}

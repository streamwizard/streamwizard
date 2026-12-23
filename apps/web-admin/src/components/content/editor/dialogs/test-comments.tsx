import { useState, type ComponentProps } from "react";
import { WHOLE_POST, type CommentSubject } from "./comment-composer";
import { CommentsSheet } from "./comments-sheet";

// Only for tests: the comments of a post without the rest of its editor.

const nothing = () => {};

export function TestComments({
  about = WHOLE_POST,
  ...props
}: Partial<ComponentProps<typeof CommentsSheet>> & { about?: CommentSubject }) {
  const [subject, setSubject] = useState(about);
  return (
    <CommentsSheet
      contentId="post"
      open
      onOpenChange={nothing}
      headings={[]}
      subject={subject}
      onSubjectChange={setSubject}
      findQuote={() => ({ found: false, why: "gone" })}
      onQuote={nothing}
      onClosed={nothing}
      {...props}
    />
  );
}

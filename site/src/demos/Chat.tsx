import { memo, useState } from "react";
import { messages } from "./data";
import "./demos.css";

const dayAndTime = new Intl.DateTimeFormat("en", { dateStyle: "medium", timeStyle: "short" });

const Message = memo(function Message({ author, text, sentAt }: (typeof messages)[number]) {
  return (
    <li>
      <small>
        {author}, {dayAndTime.format(sentAt)}
      </small>
      <p>{text}</p>
    </li>
  );
});

export default function Chat() {
  const [draft, setDraft] = useState("");

  return (
    <div className="demo">
      <div className="messages" role="log" aria-label="Chat" tabIndex={0}>
        <ul>
          {messages.map((message) => (
            <Message key={message.id} {...message} />
          ))}
        </ul>
      </div>
      <input
        className="field"
        aria-label="Message"
        placeholder="Message"
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
      />
    </div>
  );
}

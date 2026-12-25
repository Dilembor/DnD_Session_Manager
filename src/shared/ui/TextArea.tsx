import { forwardRef, type TextareaHTMLAttributes } from "react";

import "../../assets/components/Input.css";

export type TextAreaProps = TextareaHTMLAttributes<HTMLTextAreaElement>;

const TextArea = forwardRef<HTMLTextAreaElement, TextAreaProps>(
	function TextArea({ className = "", ...props }, ref) {
		return (
			<textarea
				{...props}
				ref={ref}
				className={className ? `Input Input__textarea ${className}` : "Input Input__textarea"}
			/>
		);
	},
);

TextArea.displayName = "TextArea";

export default TextArea;

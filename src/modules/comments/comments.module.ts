import { Module } from "@nestjs/common";
import { MongooseModule } from "@nestjs/mongoose";

import { CommentsController } from "./comments.controller";
import { CommentsService } from "./comments.service";
import Comment, { CommentSchema } from "../../models/comment.model";

@Module({
  imports: [
    MongooseModule.forFeature([{ name: Comment.modelName, schema: CommentSchema }]),
  ],
  controllers: [CommentsController],
  providers: [CommentsService],
  exports: [CommentsService],
})
export class CommentsModule {}

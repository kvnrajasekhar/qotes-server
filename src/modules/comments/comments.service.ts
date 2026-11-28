import { Injectable } from "@nestjs/common";
import { InjectModel } from "@nestjs/mongoose";
import { Model } from "mongoose";

import Comment, { IComment } from "../../models/comment.model";

@Injectable()
export class CommentsService {
  constructor(
    @InjectModel(Comment.modelName) private commentModel: Model<IComment>,
  ) {}
}
